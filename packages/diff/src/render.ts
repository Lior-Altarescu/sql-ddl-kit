import { MigrationReviewError } from "./review-error.js";
import { checkPartitionSteps, listAppendOffset } from "./mysql-partitions.js";
import { combineAlters } from "./combine.js";
import { mysqlEncoding } from "./normalize.js";
import { stationaryColumns } from "./mysql-position.js";
import { identityActions } from "./pg-identity.js";
import {
  generate,
  parse,
  type AlterTable,
  getCollations,
  type MysqlTarget,
  type AlterAction,
  type Column,
  type Constraint,
  type CreateTable,
  type Schema,
  type Span,
  type Statement,
  type Target,
} from "sql-ddl-kit";
import type { Change } from "./index.js";
import { splitDeferredKeys } from "./planning.js";

import { enumCast, epochCast, textInputCast } from "./casts.js";

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
function manual(reason: string): never {
  throw new MigrationReviewError(reason);
}

// MODIFY replaces attributes but MySQL retains existing keys. Repeating a
// primary key here would be rejected, and repeating UNIQUE can add a new index.
function definition(column: Column): Column {
  return {
    ...column,
    constraints: column.constraints.filter((c) => {
      // CHECK changes are rendered separately. Repeating an inline CHECK
      // would duplicate an unnamed check or collide with a retained name.
      if (c.kind === "Check") return false;
      if (c.kind === "ForeignKey")
        manual("Redefining a column with an inline reference");
      return c.kind !== "PrimaryKey" && c.kind !== "Unique";
    }),
  };
}

function pgColumn(
  change: Change,
  column: Column,
  span: Span,
  table: CreateTable,
  original: Column,
  before: Schema,
  after: Schema,
  epochUnit?: "seconds" | "milliseconds",
): AlterAction[] {
  const a = change.before as Column,
    b = change.after as Column;
  const name = column.name;
  const actions: AlterAction[] = [];
  let dropIdentityNull = false;
  const attribute = (c: Column, kind: Constraint["kind"]) =>
    c.constraints.find((k) => k.kind === kind);
  const prev = attribute(a, "Default") ?? attribute(original, "Default"),
    next = attribute(b, "Default");
  const typeChanged = !equal(a.dataType, b.dataType);
  // SERIAL transitions are validated and expanded by resolveKeys after replay.
  const changeDefault = !equal(prev, next) || typeChanged;
  if (prev && changeDefault)
    actions.push({ ...span, kind: "DropDefault", name });
  for (const kind of ["Identity", "Generated"] as const) {
    const old = attribute(a, kind),
      value = attribute(b, kind);
    if (equal(old, value)) continue;
    if (value?.kind === "Identity") continue;
    if (
      value?.kind === "Generated" &&
      old?.kind === "Generated" &&
      old.storage === value.storage &&
      !typeChanged &&
      !old.name &&
      !value.name
    ) {
      // Emit the original expression. Its comparison tree lacks parentheses.
      const generated = column.constraints.find((c) => c.kind === "Generated")!;
      actions.push({
        ...span,
        kind: "SetExpression",
        name,
        tree: generated.tree,
        expression: generated.expression,
      });
      continue;
    }
    if (value)
      manual("Adding or rewriting a PostgreSQL " + kind + " expression");
    if (old?.kind === "Generated" && old.storage !== "stored")
      manual("Dropping a virtual generated expression");
    if (kind === "Identity" && !primary(table).has(name))
      dropIdentityNull = true;
    actions.push({
      ...span,
      kind: kind === "Identity" ? "DropIdentity" : "DropExpression",
      name,
      ifExists: false,
    });
  }
  if (typeChanged)
    actions.push({
      ...span,
      kind: "AlterType",
      ...epochCast(a, b, name, epochUnit),
      ...enumCast(a, b, name, before, after),
      ...textInputCast(a, b, column, span),
      name,
      dataType: column.dataType,
    });
  const nullBefore = attribute(a, "NotNull"),
    nullAfter = attribute(b, "NotNull");
  const oldIdentity = attribute(a, "Identity");
  const identity = attribute(b, "Identity");
  if (identity?.kind === "Identity" && !equal(oldIdentity, identity)) {
    actions.push(
      ...identityActions(
        oldIdentity?.kind === "Identity" ? oldIdentity : undefined,
        identity,
        name,
        span,
        !!nullBefore,
      ),
    );
  }
  const retainedNullability =
    !!nullBefore &&
    !nullAfter &&
    (primary(table).has(name) ||
      (b.dataType.builtIn &&
        /^(smallserial|serial|bigserial)$/.test(b.dataType.name)));
  if (
    !identity &&
    !retainedNullability &&
    (!equal(nullBefore, nullAfter) || (dropIdentityNull && !nullAfter))
  ) {
    if (nullBefore?.name || nullAfter?.name)
      manual("Named nullability changes");
    actions.push({
      ...span,
      kind: nullAfter ? "SetNotNull" : "DropNotNull",
      name,
    });
  }
  if (next && changeDefault) {
    const value = column.constraints.find((c) => c.kind === "Default")!;
    actions.push({ ...span, kind: "SetDefault", name, tree: value.tree });
  }
  if (!actions.length && !retainedNullability)
    manual("Unsupported PostgreSQL column change");
  return actions;
}

function dropConstraint(
  c: Constraint,
  mysql: boolean,
  span: Span,
): AlterAction {
  if (mysql && c.kind === "PrimaryKey")
    return { ...span, kind: "DropKey", key: "PRIMARY KEY", name: "PRIMARY" };
  if (!c.name) manual("Dropping an unnamed " + c.kind);
  if (mysql && (c.kind === "ForeignKey" || c.kind === "Check"))
    return {
      ...span,
      kind: "DropKey",
      key: c.kind === "ForeignKey" ? "FOREIGN KEY" : "CHECK",
      name: c.name,
    };
  return {
    ...span,
    kind: "DropConstraint",
    ifExists: false,
    behavior: null,
    name: c.name,
  };
}

function primary(table: CreateTable) {
  return new Set(
    [
      ...table.constraints,
      ...table.columns.flatMap((c) => c.constraints),
    ].flatMap((c) => (c.kind === "PrimaryKey" ? c.columns : [])),
  );
}

// Changing a table default alone leaves existing columns untouched. Use
// explicit MODIFY definitions in the same ALTER to avoid the silent text
// width promotions possible with MySQL CONVERT TO CHARACTER SET.
function encodingChange(
  left: CreateTable,
  right: CreateTable,
  before: Schema,
  changes: Change[],
  target: MysqlTarget,
  reviewOnly: boolean,
): Statement {
  const table = right.name.join(".");
  function blocked(reason: string): never {
    throw new MigrationReviewError(reason, table);
  }
  const { CHARSET, COLLATE } = right.options;
  // A multibyte representation can outgrow a byte-limited TEXT column.
  // Never rely on warning-only truncation in a permissive session.
  if (
    before.sessionChanges.some((s) => s.key === "sql_mode") ||
    (target.sqlMode !== undefined &&
      !/(^|,)\s*(STRICT_TRANS_TABLES|STRICT_ALL_TABLES|TRADITIONAL)\s*(,|$)/i.test(
        String(target.sqlMode),
      ))
  )
    blocked("Encoding conversion without a known strict MySQL SQL mode");
  const narrowing =
    /^utf8mb4$/i.test(left.options.CHARSET) && /^utf8mb3$/i.test(CHARSET);
  const supported = /^utf8mb4$/i.test(CHARSET) || narrowing;
  const knownCollation =
    (narrowing && !COLLATE) ||
    getCollations(target).some(
      (c) =>
        c.name === COLLATE?.toLowerCase() &&
        c.charset === CHARSET?.toLowerCase(),
    );
  if (
    !/^(ascii|latin1|utf8mb3|utf8mb4)$/i.test(left.options.CHARSET) ||
    !supported ||
    !knownCollation
  )
    blocked(
      "Changing a MySQL table character set outside supported conversions or with an unresolved collation",
    );
  if (
    changes.some((c) => equal(c.table, right.name) && c.object !== "option") ||
    before.relationships.some(
      (f) => equal(f.from, right.name) || equal(f.table, right.name),
    ) ||
    left.partitionBy
  )
    blocked(
      "Changing an encoding with dependent keys, partitions or simultaneous structural edits",
    );
  let attributes = false;
  const actions: AlterAction[] = [];
  for (const col of right.columns) {
    const dt = col.dataType;
    if (col.constraints.some((c) => c.kind === "Generated")) attributes = true;
    if (/^(ENUM|SET|NATIONAL|NCHAR|NVARCHAR|LONG)( |$)/i.test(dt.name))
      blocked(
        "Changing an encoding with generated, enumerated or national columns",
      );
    if (
      !/^(CHAR|CHARACTER|VARCHAR|VARCHARACTER|(?:TINY|MEDIUM|LONG)?TEXT)( |$)/i.test(
        dt.name,
      )
    )
      continue;
    if (dt.modifiers.length) {
      if (!mysqlEncoding(dt))
        blocked("Changing an encoding with column-specific attributes");
      attributes = true;
    }
    actions.push({
      kind: "ModifyColumn",
      column: definition(col),
      start: col.start,
      end: col.end,
    });
  }
  if (!reviewOnly) {
    if (narrowing)
      throw new MigrationReviewError(
        "MySQL character set conversion from utf8mb4 to utf8mb3",
        table,
        "MYSQL_CHARSET_DOWNGRADE",
      );
    if (attributes)
      throw new MigrationReviewError(
        "Changing an encoding with generated columns or column-specific attributes",
        table,
        "MYSQL_ENCODING_ATTRIBUTES",
      );
  }
  return {
    kind: "AlterTable",
    name: right.name,
    ifExists: false,
    options: { CHARSET, ...(COLLATE && { COLLATE }) },
    actions,
    start: right.start,
    end: right.end,
  };
}

/** Only called with mapped, dependency-ordered changes. The caller verifies replay. */
export function renderChanges(
  before: Schema,
  after: Schema,
  changes: Change[],
  target: Target,
  options: {
    transactional?: boolean;
    targetSnapshot?: boolean;
    groupReplacements?: boolean;
    mysqlAlterIndexes?: boolean;
    combineCompatibleAlters?: boolean;
    reviewOnly?: boolean;
    epochUnit?: "seconds" | "milliseconds";
  } = {},
): string {
  const { prefix, suffix, tables } = splitDeferredKeys(
    before,
    after,
    changes,
    target,
  );
  const mysql = target.dialect === "mysql";
  // A full schema import may add thousands of tables and indexes at once.
  // Index both sides once, retaining component boundaries in qualified names.
  const leftTables = new Map(
    before.tables.map((t) => [JSON.stringify(t.name), t]),
  );
  const rightTables = new Map(tables.map((t) => [JSON.stringify(t.name), t]));
  // An explicit NOT NULL on an inherited PK has distinct catalog identity.
  // PostgreSQL refuses to drop or rename that inherited constraint directly.
  for (const old of before.tables) {
    if (!old.partitionOf || !old.partitionOverrides) continue;
    const next = rightTables.get(JSON.stringify(old.name));
    if (!next?.partitionOf) continue;
    const keys = primary(before.getTable(old.partitionOf.parent)!);
    for (const local of old.partitionOverrides) {
      if (
        local.column &&
        local.constraint.kind === "NotNull" &&
        keys.has(local.column) &&
        !next.partitionOverrides?.some(
          (n) => n.column === local.column && n.constraint.kind === "NotNull",
        )
      )
        manual(
          "Removing local NOT NULL from an inherited PostgreSQL primary key",
        );
    }
  }
  const indexes = (s: Schema) =>
    new Map(s.indexes.map((i) => [JSON.stringify([i.table, i.name]), i]));
  const leftIndexes = indexes(before),
    rightIndexes = indexes(after);
  const statements: Statement[] = [];
  const final: Statement[] = [];
  const bundledIndexes = new Set<string>();
  // Preserve an existing PostgreSQL unique index when the only logical
  // changes transfer it to a named key. A drop would interrupt uniqueness.
  let adoptIndex: string | undefined;
  if (!mysql && changes.length === 2) {
    const removed = changes.find(
      (c) => c.object === "index" && c.kind === "drop",
    );
    const added = changes.find(
      (c) => c.object === "constraint" && c.kind === "add",
    );
    const key = added?.after as Constraint | undefined;
    if (
      removed &&
      key?.name &&
      (key.kind === "PrimaryKey" || key.kind === "Unique") &&
      equal(removed.table, added!.table)
    ) {
      const id = JSON.stringify([removed.table, removed.name]);
      const idx = leftIndexes.get(id)!;
      if (
        idx.unique &&
        !idx.where &&
        !idx.options &&
        !idx.method &&
        idx.columns.every((c) => !c.operatorClass && !c.order) &&
        equal(
          idx.columns.map((c) => c.name),
          key.columns,
        )
      ) {
        bundledIndexes.add(id);
        adoptIndex = idx.name[0];
      }
    }
  }
  const pendingPrimary = new Map<string, AlterAction>();
  const converted = new Set<string>();
  // Keep a plain replacement in one statement. A separate DROP could
  // commit before a rejected ADD, or leave MySQL without a visible column.
  // Keep the existing dependency order for keys, expressions and partitions.
  const replacements = new Map<string, AlterAction[]>();
  const autoBatches = new Map<string, Set<string>>();
  if (options.groupReplacements || mysql) {
    const groups = new Map<string, Change[]>();
    for (const change of changes) {
      const key = JSON.stringify(change.table);
      const group = groups.get(key) ?? [];
      group.push(change);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      // MySQL validates AUTO_INCREMENT at every statement boundary. Neither
      // creating the attribute before the key nor dropping the key before
      // the attribute is legal. Keep these key transitions in a single ALTER.
      const autoNames = new Set<string>();
      if (
        mysql &&
        leftTables.has(key) &&
        rightTables.has(key) &&
        group.some((c) => c.object === "constraint" || c.object === "index")
      ) {
        // The column may be unchanged while its only index is replaced.
        for (const table of [leftTables.get(key)!, rightTables.get(key)!]) {
          for (const column of table.columns)
            if (column.constraints.some((k) => k.kind === "AutoIncrement"))
              autoNames.add(column.name);
        }
      }
      if (
        autoNames.size &&
        group.every(
          (c) =>
            c.object === "column" ||
            c.object === "index" ||
            c.object === "option" ||
            c.object === "columnOrder" ||
            (c.object === "constraint" &&
              ["PrimaryKey", "Unique", "Check"].includes(
                ((c.before ?? c.after) as Constraint).kind,
              )),
        )
      ) {
        autoBatches.set(key, autoNames);
        replacements.set(key, []);
        continue;
      }
      // A new non-null key can fail uniqueness on populated tables.
      // Keep simple replacements atomic so failure preserves the old key.
      if (
        mysql &&
        group.some((c) => c.object === "column" && c.kind === "drop") &&
        group.some((c) => c.object === "column" && c.kind === "add") &&
        group.some(
          (c) =>
            c.object === "constraint" &&
            (c.before as Constraint)?.kind === "PrimaryKey",
        ) &&
        group.some(
          (c) =>
            c.object === "constraint" &&
            (c.after as Constraint)?.kind === "PrimaryKey",
        ) &&
        group.every(
          (c) =>
            c.object === "column" ||
            c.object === "columnOrder" ||
            (c.object === "constraint" &&
              ((c.before ?? c.after) as Constraint).kind === "PrimaryKey"),
        )
      ) {
        replacements.set(key, []);
        continue;
      }
      if (
        !options.groupReplacements ||
        !group.every(
          (c) =>
            c.object === "column" && (c.kind === "add" || c.kind === "drop"),
        ) ||
        !group.some((c) => c.kind === "drop") ||
        !group.some((c) => c.kind === "add")
      )
        continue;
      const desired = rightTables.get(key)!;
      if (
        desired.partitionOf ||
        desired.columns.some((c) =>
          c.constraints.some(
            (k) =>
              k.kind === "Generated" ||
              k.kind === "AutoIncrement" ||
              k.kind === "ForeignKey",
          ),
        )
      )
        continue;
      replacements.set(key, []);
    }
  }
  const visibleColumns = new Map<string, Set<string>>();
  for (const change of changes) {
    const { kind, object, table, name } = change;
    const tableId = JSON.stringify(table);
    const left = leftTables.get(tableId);
    const right = rightTables.get(tableId);
    // A different session could resolve the same name to a permanent table.
    // MySQL can restrict a drop to temporary objects; ALTER has no such guard.
    if (left?.temporary && (!mysql || right))
      manual("Changing an existing session-local table");
    const { start, end } = (right ?? left)!;
    const span = { start, end };
    function alter(action: AlterAction | AlterAction[], finish = false) {
      const batch = object !== "columnOrder" && replacements.get(tableId);
      if (batch) {
        if (!batch.length)
          statements.push({
            ...span,
            kind: "AlterTable",
            name: table,
            ifExists: false,
            actions: batch,
          });
        batch.push(...(Array.isArray(action) ? action : [action]));
        return;
      }
      (finish ? final : statements).push({
        ...span,
        kind: "AlterTable",
        name: table,
        ifExists: false,
        actions: Array.isArray(action) ? action : [action],
      });
    }
    if (object === "table") {
      if (kind === "alter") manual("Table persistence or settings");
      if (right?.partitionOf) {
        const parent = after.getTable(right.partitionOf.parent)!;
        for (const c of right.constraints)
          if (
            c.kind === "ForeignKey" &&
            !parent.constraints.some((k) => equal(k, c)) &&
            !right.partitionOverrides?.some((l) => equal(l.constraint, c))
          )
            alter({ ...span, kind: "AddConstraint", constraint: c }, true);
      }
      if (
        right?.partitionOf &&
        right.partitionOverrides?.some(
          (l) =>
            (l.constraint.kind === "PrimaryKey" ||
              l.constraint.kind === "Unique") &&
            before.indexes.some(
              (i) =>
                i.unique &&
                equal(i.table, right.partitionOf!.parent) &&
                equal(
                  i.columns.map((c) => c.name),
                  (l.constraint as { columns: string[] }).columns,
                ),
            ),
        )
      ) {
        // Creating a partition directly may create a second inherited unique
        // index. Build its local key first so ATTACH can reuse that index.
        const { parent, bound } = right.partitionOf;
        if (
          right.partitionBy ||
          right.partitionOverrides.some((l) => l.column !== undefined)
        )
          manual("Mixed partition overrides with an inherited unique index");
        statements.push({
          ...right,
          partitionOf: undefined,
          partitionOverrides: undefined,
          likeWithDefaultsAndConstraints: parent,
          columns: [],
          constraints: right.partitionOverrides.map((l) => l.constraint),
        });
        statements.push({
          ...span,
          kind: "AlterTable",
          name: parent,
          ifExists: false,
          actions: [],
          partitionLink: { child: table, bound },
        });
      } else if (right) statements.push(right);
      else
        statements.push({
          ...span,
          kind: "DropTable",
          names: [table],
          ifExists: false,
          temporary: left!.temporary,
          behavior: null,
        });
    } else if (object === "index") {
      if (!right) continue;
      const id = JSON.stringify([table, name]);
      if (bundledIndexes.has(id)) continue;
      const old = leftIndexes.get(id),
        next = rightIndexes.get(id);
      if (
        mysql &&
        old &&
        next &&
        old.invisible !== next.invisible &&
        equal(
          { ...(change.before as object), invisible: undefined },
          { ...(change.after as object), invisible: undefined },
        )
      ) {
        alter({
          ...span,
          kind: "AlterIndexVisibility",
          name: name![0],
          invisible: !!next.invisible,
        });
        continue;
      }
      if (mysql && options.mysqlAlterIndexes) {
        const actions: AlterAction[] = [];
        if (old)
          actions.push({
            ...span,
            kind: "DropKey",
            key: "INDEX",
            name: name![0],
          });
        if (next && (left || !next.inline)) {
          const {
            columns,
            unique,
            fulltext,
            spatial,
            parser,
            mysqlBtree,
            indexComment,
            invisible,
          } = next;
          actions.push({
            ...span,
            kind: "AddConstraint",
            constraint: {
              ...span,
              kind: "Index",
              indexName: name![0],
              unique,
              fulltext,
              spatial,
              parser,
              mysqlBtree,
              indexComment,
              invisible,
              columns: columns.flatMap((p) =>
                p.name === null ? [] : [p.name],
              ),
              parts: columns,
            },
          });
        }
        if (actions.length) alter(actions);
        continue;
      }
      const autoNames = autoBatches.get(tableId);
      if (
        autoNames &&
        [old, next].some(
          (index) =>
            index?.columns[0].name && autoNames.has(index.columns[0].name),
        )
      ) {
        if (old)
          alter({ ...span, kind: "DropKey", key: "INDEX", name: name![0] });
        if (next) {
          const constraint = right.constraints.find(
            (k) => k.kind === "Index" && k.indexName === name![0],
          );
          if (!constraint)
            manual("Changing a standalone index with AUTO_INCREMENT");
          alter({ ...span, kind: "AddConstraint", constraint });
        }
        continue;
      }
      if (next?.attachedTo) {
        if (!equal(old?.attachedTo, next.attachedTo))
          final.push({
            ...span,
            kind: "AttachIndexPartition",
            name: next.attachedTo,
            child: [...table.slice(0, -1), ...next.name],
          });
        if (old && equal({ ...old, attachedTo: next.attachedTo }, next))
          continue;
      }
      if (old?.attachedTo && !next) continue;
      if (old)
        statements.push({
          ...span,
          kind: "DropIndex",
          name:
            !mysql && old.name.length === 1
              ? [...table.slice(0, -1), ...old.name]
              : old.name,
          ifExists: false,
          ...(mysql ? { table } : {}),
        });
      if (next && (left || !next.inline)) {
        // A matching local key must exist before the parent unique index
        // is created, otherwise PostgreSQL builds a redundant child index.
        const defer =
          !mysql &&
          right.partitionBy &&
          tables.some(
            (t) =>
              equal(t.partitionOf?.parent, table) &&
              ((next.unique &&
                t.partitionOverrides?.some(
                  ({ constraint }) =>
                    (constraint.kind === "PrimaryKey" ||
                      constraint.kind === "Unique") &&
                    equal(
                      constraint.columns,
                      next.columns.map((c) => c.name),
                    ),
                )) ||
                after.indexes.some(
                  (i) =>
                    equal(i.table, t.name) &&
                    i.unique === next.unique &&
                    equal(i.columns, next.columns),
                )),
          );
        (defer ? final : statements).push({ ...next, inline: false });
      }
    } else if (object === "option" || object === "partition") {
      const offset = mysql && listAppendOffset(change);
      if (offset) {
        statements.push({
          ...span,
          kind: "AlterTable",
          name: table,
          ifExists: false,
          actions: [],
          addPartitions: right!.partitionBy!.partitions!.slice(offset),
        });
        continue;
      }
      if (!mysql) {
        // Never leave rows detached on an autocommit connection. Detach all
        // edited leaves first so adjacent bounds can change together.
        const prev = left!.partitionOf,
          next = right!.partitionOf;
        if (
          options.transactional &&
          !prev &&
          next &&
          name![0] === "partitionOf" &&
          changes.length === 1 &&
          !before.indexes.some((i) => equal(i.table, table)) &&
          !left!.partitionBy &&
          before.getTable(next.parent)?.partitionBy &&
          !before.relationships.length
        ) {
          final.push({
            ...span,
            kind: "AlterTable",
            name: next.parent,
            ifExists: false,
            actions: [],
            partitionLink: { child: table, bound: next.bound },
          });
          continue;
        }
        if (
          !options.transactional ||
          name![0] !== "partitionOf" ||
          !prev ||
          !next ||
          !equal(prev.parent, next.parent) ||
          prev.bound.kind !== next.bound.kind ||
          changes.some((c) => c.object !== "partition") ||
          left!.partitionBy ||
          !before.getTable(prev.parent)?.partitionBy ||
          before.relationships.length
        )
          manual(
            "Changing PostgreSQL partition bounds outside an isolated transactional leaf rebind",
          );
        const parent = prev.parent;
        const base = {
          ...span,
          kind: "AlterTable" as const,
          name: parent,
          ifExists: false,
          actions: [],
        };
        statements.push({
          ...base,
          partitionLink: { child: table, bound: null },
        });
        final.push({
          ...base,
          partitionLink: { child: table, bound: next.bound },
        });
        continue;
      }
      if (object === "option" && ["CHARSET", "COLLATE"].includes(name![0])) {
        if (!converted.has(tableId))
          statements.push(
            encodingChange(
              left!,
              right!,
              before,
              changes,
              target,
              options.reviewOnly === true,
            ),
          );
        converted.add(tableId);
        continue;
      }
      if (
        object === "option" &&
        kind === "drop" &&
        !(
          mysql &&
          (name![0] === "ROW_FORMAT" ||
            (options.targetSnapshot && name![0] === "KEY_BLOCK_SIZE"))
        )
      )
        manual("Resetting a table option");
      statements.push({
        ...span,
        kind: "AlterTable",
        name: table,
        ifExists: false,
        actions: [],
        ...(object === "option"
          ? {
              options: {
                [name![0]]:
                  right!.options[name![0]] ??
                  (name![0] === "KEY_BLOCK_SIZE" ? "0" : "DEFAULT"),
              },
            }
          : {
              partitionBy:
                kind === "drop" ? null : (right!.partitionBy ?? null),
            }),
      });
    } else if (object === "constraint") {
      // A parent's constraint change is replayed on attached children by the
      // database and the schema builder. Preserve child-only constraints.
      const parent = right!.partitionOf?.parent;
      if (
        parent &&
        changes.some(
          (c) =>
            c.object === "constraint" &&
            equal(c.table, parent) &&
            equal(c.before, change.before) &&
            equal(c.after, change.after),
        )
      )
        continue;
      const old = change.before as Constraint | undefined,
        next = change.after as Constraint | undefined;
      if (old) {
        if (
          old.kind === "ForeignKey" &&
          before.implicitIndexes.some(
            (i) =>
              equal(i.table, table) &&
              equal(i.columns, old.columns) &&
              !after.implicitIndexes.some((nextIndex) => equal(i, nextIndex)),
          )
        )
          manual(
            "The implicit index retained by MySQL after a foreign key drop",
          );
        if (
          old.notValid &&
          next &&
          equal({ ...old, notValid: undefined }, next)
        ) {
          alter({ ...span, kind: "ValidateConstraint", name: old.name! });
          continue;
        }
        // AUTO_INCREMENT must stay indexed throughout the key replacement.
        const drop = dropConstraint(old, mysql, span);
        if (mysql && old.kind === "PrimaryKey" && primary(right!).size)
          pendingPrimary.set(tableId, drop);
        else alter(drop);
        // Dropping a primary key does not remove the implicit NOT NULL flag.
        if (old.kind === "PrimaryKey") {
          const retained = primary(right!);
          for (const column of right!.columns) {
            if (
              !old.columns.includes(column.name) ||
              autoBatches.get(tableId)?.has(column.name) ||
              retained.has(column.name) ||
              (!mysql &&
                column.dataType.builtIn &&
                /^(smallserial|serial|bigserial)$/i.test(
                  column.dataType.name,
                )) ||
              column.constraints.some((c) =>
                ["NotNull", "Identity", "AutoIncrement"].includes(c.kind),
              )
            )
              continue;
            alter(
              mysql
                ? { ...span, kind: "ModifyColumn", column: definition(column) }
                : { ...span, kind: "DropNotNull", name: column.name },
              true,
            );
          }
        }
      }
      if (next) {
        if (
          (next.kind === "PrimaryKey" || next.kind === "Unique") &&
          next.attachedTo
        )
          final.push({
            ...span,
            kind: "AttachIndexPartition",
            name: next.attachedTo,
            child: [...table.slice(0, -1), next.name!],
          });
        const add: AlterAction = {
          ...span,
          kind: "AddConstraint",
          constraint: adoptIndex
            ? ({ ...next, usingIndex: adoptIndex } as Constraint)
            : next,
        };
        const drop = next.kind === "PrimaryKey" && pendingPrimary.get(tableId);
        if (drop) {
          alter([drop, add]);
          pendingPrimary.delete(tableId);
        } else alter(add);
      }
    } else if (object === "columnOrder") {
      if (!mysql) manual("PostgreSQL column order");
      // Added columns have been appended. Equal-length subsequences
      // preferentially retain existing columns.
      const order = left!.columns.map((c) => c.name);
      const desired = right!.columns.map((c) => c.name);
      const known = new Set(order);
      const added = desired.filter((name) => !known.has(name));
      const keep = stationaryColumns(
        [...order, ...added],
        desired,
        new Set(added),
      );
      right!.columns.forEach((column, i) => {
        if (keep.has(column.name)) return;
        alter(
          {
            ...span,
            kind: "ModifyColumn",
            column: definition(column),
            position: i ? { after: desired[i - 1] } : { first: true },
          },
          true,
        );
      });
    } else {
      // PostgreSQL applies ALTER COLUMN on a partitioned parent to its children.
      if (right!.partitionOf) {
        const parent = right!.partitionOf.parent;
        const inherited = changes.find(
          (c) =>
            c.object === "column" &&
            equal(c.table, parent) &&
            equal(c.name, name),
        );
        if (inherited) {
          if (
            equal(inherited.after, change.after) &&
            equal(inherited.before, change.before)
          )
            continue;
          if (kind === "alter" && inherited.kind === "alter") {
            const desired = change.after as Column;
            const prior = change.before as Column;
            const inheritedBefore = inherited.before as Column;
            const inheritedAfter = inherited.after as Column;
            const withoutNN = (c: Column) =>
              c.constraints.filter((attr) => attr.kind !== "NotNull");
            if (
              equal(prior.dataType, inheritedBefore.dataType) &&
              equal(desired.dataType, inheritedAfter.dataType) &&
              equal(withoutNN(prior), withoutNN(desired))
            ) {
              const required = desired.constraints.some(
                (attr) => attr.kind === "NotNull",
              );
              if (
                required !==
                prior.constraints.some((attr) => attr.kind === "NotNull")
              )
                alter(
                  {
                    ...span,
                    kind: required ? "SetNotNull" : "DropNotNull",
                    name: desired.name,
                  },
                  true,
                );
              continue;
            }
          }
        }
        if (kind !== "alter") manual("Changing a partition-local column");
      }
      const key = name![0];
      const column = right!.columns.find((c) => c.name === key);
      if (mysql && !replacements.has(tableId)) {
        // Each ALTER commits separately. In-memory replay can pass through
        // zero visible columns, but MySQL rejects that intermediate state.
        let visible = visibleColumns.get(tableId);
        if (!visible) {
          visible = new Set(
            left!.columns
              .filter((c) => c.visibility !== "invisible")
              .map((c) => c.name),
          );
          visibleColumns.set(tableId, visible);
        }
        if (
          !column &&
          right!.columns.some((c) => c.name.toLowerCase() === key.toLowerCase())
        )
          manual("Changing only the case of a MySQL column name");
        if (!column || column.visibility === "invisible") visible.delete(key);
        else visible.add(key);
        if (!visible.size) manual("Removing the last visible MySQL column");
      }
      if (!column)
        alter({
          ...span,
          kind: "DropColumn",
          name: key,
          ifExists: false,
          behavior: null,
        });
      else if (kind === "add") {
        const add: AlterAction = {
          ...span,
          kind: "AddColumn",
          column:
            mysql && pendingPrimary.has(tableId)
              ? {
                  ...column,
                  constraints: column.constraints.filter(
                    (c) => c.kind !== "PrimaryKey",
                  ),
                }
              : column,
          ifNotExists: false,
        };
        // MySQL rejects even a transient unindexed AUTO_INCREMENT column.
        const supporting =
          mysql &&
          column.constraints.some((c) => c.kind === "AutoIncrement") &&
          right!.constraints.find(
            (c) =>
              c.kind === "Index" &&
              c.indexName &&
              c.columns[0] === key &&
              !leftIndexes.has(JSON.stringify([table, [c.indexName]])),
          );
        if (supporting && supporting.kind === "Index") {
          bundledIndexes.add(JSON.stringify([table, [supporting.indexName]]));
          alter([
            add,
            { ...span, kind: "AddConstraint", constraint: supporting },
          ]);
        } else alter(add);
      } else if (mysql) {
        const withoutDefault = (c: Column) => ({
          ...c,
          constraints: c.constraints.filter((k) => k.kind !== "Default"),
        });
        if (
          equal(
            withoutDefault(change.before as Column),
            withoutDefault(change.after as Column),
          )
        ) {
          const value = column.constraints.find((c) => c.kind === "Default");
          // ALTER COLUMN accepts literals or parenthesized expressions.
          // A bare CURRENT_TIMESTAMP is legal only in the full definition.
          // DROP DEFAULT disables implicit NULL on nullable columns. Use
          // the complete target definition to restore omission semantics.
          if (
            value &&
            (value.tree.kind === "Literal" || value.tree.kind === "Group")
          ) {
            alter({ ...span, kind: "SetDefault", name: key, tree: value.tree });
            continue;
          }
        }
        const virtual = (c: Column) =>
          c.constraints.some(
            (k) => k.kind === "Generated" && k.storage === "virtual",
          );
        if (
          virtual(change.before as Column) !== virtual(change.after as Column)
        )
          manual(
            "MySQL cannot switch a virtual column to or from physical storage using MODIFY",
          );
        alter({ ...span, kind: "ModifyColumn", column: definition(column) });
      } else
        for (const a of pgColumn(
          change,
          column,
          span,
          right!,
          left!.columns.find((c) => c.name === key)!,
          before,
          after,
          options.epochUnit,
        ))
          alter(a);
    }
  }
  // PostgreSQL propagates parent DEFAULT changes to existing children.
  // Reapply explicit local defaults after that recursive action.
  for (const t of tables) {
    if (!t.partitionOf || !t.partitionOverrides || !before.getTable(t.name))
      continue;
    for (const local of t.partitionOverrides) {
      if (
        local.constraint.kind === "Default" &&
        changes.some(
          (c) =>
            c.object === "column" &&
            equal(c.table, t.partitionOf!.parent) &&
            c.name![0] === local.column,
        )
      ) {
        final.push({
          kind: "AlterTable",
          name: t.name,
          start: t.start,
          end: t.end,
          ifExists: false,
          actions: [
            {
              kind: "SetDefault",
              name: local.column!,
              tree: local.constraint.tree,
              start: t.start,
              end: t.end,
            },
          ],
        });
      }
    }
  }
  const ordered = [...statements, ...final];
  const steps =
    mysql && options.combineCompatibleAlters !== false
      ? combineAlters(ordered)
      : ordered;
  if (mysql) checkPartitionSteps(before, steps, target);
  return [prefix, generate(steps, target), suffix].filter(Boolean).join("\n");
}

// Only combine independent edits on one table. Never move work across
// constraint/index changes or reorder edits to expression dependencies.
export function optimizeMysqlColumns(
  source: Schema,
  after: Schema,
  sql: string,
  target: MysqlTarget,
  onMove?: (table: string[], column: string) => void,
): string {
  if (!sql.includes("MODIFY COLUMN")) return sql;
  const statements = parse(sql, target);
  const first = statements[0];
  if (first.kind !== "AlterTable") return sql;
  const renamed = new Map<string, string>();
  const edited = new Set<string>();
  const changed = new Set<string>();
  for (const s of statements) {
    if (
      s.kind !== "AlterTable" ||
      !equal(first.name, s.name) ||
      s.actions.length !== 1
    )
      return sql;
    const action = s.actions[0];
    if (action.kind === "RenameColumn") {
      renamed.set(action.to, action.name);
      changed.add(action.to);
    } else if (action.kind === "ModifyColumn") {
      if (!action.position) {
        edited.add(action.column.name);
        changed.add(action.column.name);
      }
    } else return sql;
  }
  const right = after.getTable(first.name)!;
  if (
    right.columns.some((c) =>
      c.constraints.some(
        (k) =>
          k.kind === "Generated" ||
          k.kind === "ForeignKey" ||
          (k.kind === "Default" && k.tree.kind !== "Literal"),
      ),
    )
  )
    return sql;
  const names = new Map([...renamed].map(([to, from]) => [from, to]));
  const original = source
    .getTable(first.name)!
    .columns.map((c) => names.get(c.name) ?? c.name);
  const desired = right.columns.map((c) => c.name);
  const keep = stationaryColumns(original, desired, changed);
  const result: AlterTable[] = [];
  const span = { start: first.start, end: first.end };
  right.columns.forEach((column, i) => {
    const current = column.name;
    const old = renamed.get(current);
    const move = !keep.has(current);
    if (!move && !changed.has(current)) return;
    const action: AlterAction =
      old && !move && !edited.has(current)
        ? { ...span, kind: "RenameColumn", name: old, to: current }
        : {
            ...span,
            ...(old
              ? ({ kind: "ChangeColumn", name: old } as const)
              : ({ kind: "ModifyColumn" } as const)),
            column: definition(column),
          };
    if (move && action.kind !== "RenameColumn") {
      action.position = i ? { after: desired[i - 1] } : { first: true };
      onMove?.(first.name, current);
    }
    result.push({ ...first, actions: [action] });
  });
  return generate(result, target);
}
