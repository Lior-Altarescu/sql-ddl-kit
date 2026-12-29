import { MigrationReviewError } from "./review-error.js";
import { deferredForeignKeys, foreignId } from "./planning.js";
import { alignPgIdentity } from "./pg-identity.js";
import {
  pgCatalogExpressions,
  pgIndexExpressions,
} from "./pg-catalog-expressions.js";
import { specialReference } from "./normalize.js";
import type {
  Column,
  Constraint,
  CreateTable,
  CreateIndex,
  Schema,
  Target,
} from "sql-ddl-kit";
import type { Change } from "./index.js";

// Keep expression trees and identifier components. Offsets and source text
// belong to a particular migration history, not the resulting database.
export function snapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snapshot);
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = Object.create(null);
  for (const field of Object.keys(source).sort()) {
    if ("kind" in source && ["start", "end", "ifNotExists"].includes(field))
      continue;
    if (field === "expression" && "tree" in source) continue;
    // Ordinary identifiers are already resolved by the parser. Quoting still
    // distinguishes special SQL values such as CURRENT_DATE from columns.
    if (
      field === "quoted" &&
      source.kind === "Reference" &&
      !specialReference(String(source.name))
    )
      continue;
    if (
      (field === "inline" || field === "inferredName") &&
      source.kind === "CreateIndex"
    )
      continue;
    result[field] =
      source.kind === "DataType" && source.builtIn && field === "name"
        ? String(source[field]).toLowerCase()
        : snapshot(source[field]);
  }
  return result;
}

const key = (x: unknown) => JSON.stringify(x);
function pairs<T>(
  a: T[],
  b: T[],
  id: (value: T) => string,
  visit: (left: T | undefined, right: T | undefined) => void,
) {
  const left = new Map(a.map((v) => [id(v), v]));
  const right = new Map(b.map((v) => [id(v), v]));
  if (left.size !== a.length || right.size !== b.length)
    throw new Error("Ambiguous object identity");
  for (const name of new Set([...left.keys(), ...right.keys()]))
    visit(left.get(name), right.get(name));
}

// Lift inline constraints on surviving columns. A MySQL primary key swap
// also needs explicit key nodes when both underlying columns change.
function project(
  table: CreateTable,
  surviving: Set<string>,
  replacingPrimary: boolean,
) {
  const constraints = table.constraints.filter(
    (c) => c.kind !== "Index" || !c.indexName,
  );
  const columns = table.columns.map((column) => {
    const retained = surviving.has(column.name);
    if (!retained && !replacingPrimary) return column;
    const local = column.constraints.filter((c) => {
      if (!retained && c.kind !== "PrimaryKey") return true;
      if (!["Check", "PrimaryKey", "Unique", "ForeignKey"].includes(c.kind))
        return true;
      constraints.push(c);
      return false;
    });
    return { ...column, constraints: local };
  });
  return { columns, constraints };
}

function hasPrimary(t: CreateTable) {
  return (
    t.constraints.some((c) => c.kind === "PrimaryKey") ||
    t.columns.some((col) =>
      col.constraints.some((c) => c.kind === "PrimaryKey"),
    )
  );
}
// MySQL stores unnamed UNIQUE constraints as named indexes. Reserve all
// explicit requests first, then consume each remaining definition once.
function mysqlUniqueMatches(before: Schema, after: Schema) {
  const identity = (i: CreateIndex) => key([i.table, i.name]);
  const reserved = new Set(
    after.indexes.filter((i) => !i.inferredName).map(identity),
  );
  // CONSTRAINT uq UNIQUE (...) also gives MySQL an explicit index name.
  const symbols = new Set<string>();
  for (const table of after.tables) {
    for (const c of table.constraints) {
      if (c.kind === "Unique" && c.name)
        symbols.add(key([table.name, [c.name]]));
    }
  }
  const available = new Map<string, CreateIndex[]>();
  const matched = new Set<CreateIndex>();
  const shape = ({ name, ...index }: CreateIndex) => key(snapshot(index));
  for (const index of before.indexes) {
    if (!index.unique || reserved.has(identity(index))) continue;
    const id = symbols.has(identity(index))
      ? key(snapshot(index))
      : shape(index);
    const group = available.get(id) ?? [];
    group.push(index);
    available.set(id, group);
  }
  function take(id: string) {
    const index = available.get(id)?.pop();
    if (!index) return false;
    matched.add(index);
    return true;
  }
  for (const index of after.indexes) {
    if (index.inferredName && take(shape(index))) matched.add(index);
  }
  return {
    keep: (index: CreateIndex) => !matched.has(index),
    takeConstraint(table: string[], c: Constraint) {
      if (c.kind !== "Unique") return false;
      return take(
        key(
          snapshot({
            kind: "CreateIndex",
            ...(c.name && { name: [c.name] }),
            table,
            unique: true,
            columns: c.columns.map((name) => ({ name, order: null })),
          }),
        ),
      );
    },
  };
}

export function compareStructure(
  before: Schema,
  after: Schema,
  target?: Target,
  pgCatalog = false,
): Change[] {
  for (const name of [
    "namespaces",
    "sessionChanges",
    "extensions",
    "domains",
    "views",
    "sequences",
    "types",
  ] as const) {
    if (key(snapshot(before[name])) !== key(snapshot(after[name])))
      throw new MigrationReviewError("Unsupported change to " + name);
  }
  const changes: Change[] = [];
  const unique =
    target?.dialect === "mysql" ? mysqlUniqueMatches(before, after) : undefined;
  function record(
    object: Change["object"],
    table: string[],
    a: unknown,
    b: unknown,
    name?: string[],
  ) {
    // Exact matches need no canonical snapshots. Keep identity and
    // duplicate checks in pairs() even when both inputs are identical.
    if (a === b || key(a) === key(b)) return;
    const left = snapshot(a),
      right = snapshot(b);
    if (key(left) === key(right)) return;
    changes.push({
      object,
      table: [...table],
      kind: a === undefined ? "add" : b === undefined ? "drop" : "alter",
      ...(name && { name: [...name] }),
      ...(a !== undefined && { before: left }),
      ...(b !== undefined && { after: right }),
    });
  }
  pairs(
    before.tables,
    after.tables,
    (t) => key(t.name),
    (a, b) => {
      const table = (a ?? b)!.name;
      if (!a || !b) return record("table", table, a, b);
      // Unchanged tables need no projection or constraint snapshots. Keep
      // duplicate-column detection, even on byte-identical definitions.
      if (key(a) === key(b)) {
        if (new Set(a.columns.map((c) => c.name)).size !== a.columns.length)
          throw new Error("Ambiguous object identity");
        return;
      }
      const settings = ({
        columns,
        constraints,
        options,
        partitionBy,
        partitionOf,
        partitionOverrides,
        ...rest
      }: CreateTable) => rest;
      record("table", table, settings(a), settings(b));
      for (const name of ["partitionBy", "partitionOf"] as const)
        record("partition", table, a[name], b[name], [name]);
      pairs(
        Object.entries(a.options),
        Object.entries(b.options),
        ([k]) => k,
        (x, y) => record("option", table, x?.[1], y?.[1], [(x ?? y)![0]]),
      );
      const from = a.columns.map((c) => c.name),
        to = b.columns.map((c) => c.name);
      const oldNames = new Set(from),
        newNames = new Set(to);
      // SHOW CREATE cannot prove whether this invisible identity was
      // generated by the server or supplied explicitly. Never silently drop it.
      if (
        unique &&
        a.columns.some(
          (col) =>
            col.name.toLowerCase() === "my_row_id" &&
            col.visibility === "invisible" &&
            col.constraints.some((c) => c.kind === "AutoIncrement") &&
            !newNames.has(col.name),
        )
      )
        throw new MigrationReviewError(
          "Removing a possible MySQL generated invisible primary key",
          table.join("."),
        );
      const appended = [
        ...from.filter((n) => newNames.has(n)),
        ...to.filter((n) => !oldNames.has(n)),
      ];
      if (key(appended) !== key(to)) record("columnOrder", table, from, to);
      const replacingPrimary =
        target?.dialect === "mysql" && hasPrimary(a) && hasPrimary(b);
      const left = project(a, newNames, replacingPrimary),
        right = project(b, oldNames, replacingPrimary);
      if (pgCatalog) {
        pgCatalogExpressions(left);
        pgCatalogExpressions(right);
      }
      // PostgreSQL catalogs always supply constraint names. For raw requests
      // reserve explicit names first, then consume exact definitions once.
      if (unique || pgCatalog) {
        const named = new Set(right.constraints.map((c) => c.name));
        const generated = new Map<string, Constraint[]>();
        for (const c of left.constraints) {
          const prefix =
            table.at(-1)! + (c.kind === "Check" ? "_chk_" : "_ibfk_");
          if (
            !c.name ||
            (!pgCatalog &&
              ((c.kind !== "Check" && c.kind !== "ForeignKey") ||
                !c.name.startsWith(prefix) ||
                !/^[1-9][0-9]*$/.test(c.name.slice(prefix.length)))) ||
            named.has(c.name)
          )
            continue;
          const { name, ...body } = c;
          const id = key(snapshot(body));
          const group = generated.get(id) ?? [];
          group.push(c);
          generated.set(id, group);
        }
        right.constraints = right.constraints.map((c) =>
          (pgCatalog || c.kind === "Check" || c.kind === "ForeignKey") &&
          !c.name
            ? (generated.get(key(snapshot(c)))?.pop() ?? c)
            : c,
        );
      }
      // Unnamed constraints are a multiset. Reordering two checks or adding a
      // second identical check must neither invent nor hide a change.
      function identify(list: Constraint[]) {
        const counts = new Map<string, number>();
        return list.map((c) => {
          const id =
            c.name !== undefined ? key([c.kind, c.name]) : key(snapshot(c));
          const count = counts.get(id) ?? 0;
          counts.set(id, count + 1);
          return { id: key([id, count]), c };
        });
      }
      pairs(
        identify(left.constraints),
        identify(right.constraints),
        (x) => x.id,
        (x, y) => {
          if (!x && unique?.takeConstraint(table, y!.c)) return;
          const name = (x ?? y)!.c.name;
          record(
            "constraint",
            table,
            x?.c,
            y?.c,
            name === undefined ? undefined : [name],
          );
        },
      );
      pairs(
        left.columns,
        right.columns,
        (c) => c.name,
        (x, y) => {
          if (pgCatalog && x && y) alignPgIdentity(x, y);
          record("column", table, x, y, [(x ?? y)!.name]);
        },
      );
    },
  );
  if (pgCatalog) {
    pgIndexExpressions(before);
    pgIndexExpressions(after);
  }
  // MySQL may keep a preexisting supporting KEY instead of generating
  // one with the FK symbol. Consume one plain index per implicit definition.
  const implicit = new Set(
    after.implicitIndexes.map((i) =>
      key(
        snapshot({
          kind: "CreateIndex",
          table: i.table,
          unique: false,
          columns: i.columns.map((name) => ({ name, order: null })),
        }),
      ),
    ),
  );
  pairs(
    unique ? before.indexes.filter(unique.keep) : before.indexes,
    unique ? after.indexes.filter(unique.keep) : after.indexes,
    (i) => key([i.table, i.name]),
    (a, b) => {
      if (unique && !b && after.implicitIndexes.length) {
        const { name, ...body } = a!;
        if (implicit.delete(key(snapshot(body)))) return;
        // Dropping the only covering index can fail with ER_DROP_INDEX_FK.
        // Never equate a wider or unique key to a plain implicit index.
        if (
          after.implicitIndexes.some(
            (i) =>
              key(i.table) === key(body.table) &&
              i.columns.every((col, j) => col === body.columns[j]?.name),
          )
        ) {
          throw new MigrationReviewError(
            "Replacing a MySQL foreign key supporting index",
            body.table.join("."),
          );
        }
      }
      const index = (a ?? b)!;
      record("index", index.table, a, b, index.name);
    },
  );
  return changes;
}

/** Order by dependencies in the target, reversing the source edges for drops. */
export function orderChanges(
  changes: Change[],
  before: Schema,
  after: Schema,
  target?: Target,
): Change[] {
  // A retargeted FK must release its old key before its replacement exists.
  // Separate drops from additions so each can follow its own dependencies.
  const constraintPairs: [Change, Change][] = [];
  const releasedPrimary = new Map<string, Change>();
  if (target) {
    for (const c of changes)
      if (
        c.object === "constraint" &&
        c.kind === "drop" &&
        (c.before as Constraint).kind === "PrimaryKey"
      )
        releasedPrimary.set(key(c.table), c);
    const changedTypes = new Set(
      changes
        .filter(
          (c) =>
            c.object === "column" &&
            c.kind === "alter" &&
            key((c.before as Column).dataType) !==
              key((c.after as Column).dataType),
        )
        .map((c) => key(c.table)),
    );
    // InnoDB cannot change an integer type on either side of a live FK.
    // Don't silently interrupt referential integrity in non-atomic DDL.
    if (target.dialect === "mysql" && changedTypes.size) {
      const signature = (column: Column) => {
        const type = column.dataType;
        return key([
          type.name,
          type.modifiers.some((mod) => /^(unsigned|zerofill)$/i.test(mod)),
        ]);
      };
      const modified = new Set(
        changes
          .filter(
            (c) =>
              c.object === "column" &&
              c.kind === "alter" &&
              signature(c.before as Column) !== signature(c.after as Column),
          )
          .map((c) => key([c.table, c.name![0].toLowerCase()])),
      );
      const retained = new Set(
        after.relationships.map(({ name, ...fk }) => key(snapshot(fk))),
      );
      for (const { name, ...fk } of before.relationships) {
        if (
          retained.has(key(snapshot(fk))) &&
          (fk.columns.some((name) =>
            modified.has(key([fk.from, name.toLowerCase()])),
          ) ||
            fk.references.some((name) =>
              modified.has(key([fk.table, name.toLowerCase()])),
            ))
        )
          throw new MigrationReviewError(
            "Changing the type of a column bound by a retained MySQL foreign key",
          );
      }
    }
    changes = changes.flatMap((c): Change[] => {
      if (c.object !== "constraint" || c.kind !== "alter") return [c];
      const old = c.before as Constraint;
      const updated = c.after as Constraint;
      // Changing a CHECK and its input type together requires dropping the
      // old expression first. It may no longer type-check on the new column.
      const splitCheck =
        target.dialect === "postgresql" &&
        old.kind === "Check" &&
        updated.kind === "Check" &&
        changedTypes.has(key(c.table)) &&
        key(old.tree) !== key(updated.tree);
      if (
        !splitCheck &&
        (old.kind !== "ForeignKey" ||
          updated.kind !== "ForeignKey" ||
          (target.dialect === "postgresql" &&
            key([old.table, old.columns, old.references]) ===
              key([updated.table, updated.columns, updated.references])))
      )
        return [c];
      const split: [Change, Change] = [
        {
          kind: "drop",
          object: c.object,
          table: c.table,
          name: c.name,
          before: c.before,
        },
        {
          kind: "add",
          object: c.object,
          table: c.table,
          name: c.name,
          after: c.after,
        },
      ];
      constraintPairs.push(split);
      return split;
    });
  }
  if (target?.dialect === "mysql") {
    // A replacement key may cover only the new expression, while the old
    // key covers only the old one. Release the old layout before switching.
    const rekeyed = new Set(
      changes
        .filter((c) =>
          c.object === "index"
            ? (c.before as CreateIndex | undefined)?.unique ||
              (c.after as CreateIndex | undefined)?.unique
            : c.object === "constraint" &&
              [c.before, c.after].some(
                (node) =>
                  node &&
                  ["PrimaryKey", "Unique"].includes((node as Constraint).kind),
              ),
        )
        .map((c) => key(c.table)),
    );
    changes = changes.flatMap((c): Change[] => {
      if (
        c.object !== "partition" ||
        c.kind !== "alter" ||
        !rekeyed.has(key(c.table))
      )
        return [c];
      const inputs = (layout: unknown) => {
        const by = layout as NonNullable<CreateTable["partitionBy"]>;
        return key([by.keys, by.subpartition?.keys]);
      };
      if (inputs(c.before) === inputs(c.after)) return [c];
      const { before: old, after: desired, ...rest } = c;
      return [
        { ...rest, kind: "drop", before: old },
        { ...rest, kind: "add", after: desired },
      ];
    });
  }
  const next = new Map(changes.map((c) => [c, new Set<Change>()]));
  const degree = new Map(changes.map((c) => [c, 0]));
  function edge(first: Change, second: Change) {
    const links = next.get(first)!;
    if (first === second || links.has(second)) return;
    links.add(second);
    degree.set(second, degree.get(second)! + 1);
  }
  // Names can be reused across tables. Their lifetime still has to be ordered
  // inside the owning namespace, even when the two tables share no FK.
  const released = new Map<string, Change>();
  const removed = new Set<string>();
  for (const c of changes)
    if (c.object === "table" && c.kind === "drop")
      removed.add(key([c.table.length === 1, c.table.at(-1)]));
  for (const c of changes)
    if (
      c.object === "table" &&
      c.kind === "add" &&
      removed.has(key([c.table.length !== 1, c.table.at(-1)]))
    )
      throw new MigrationReviewError("Ambiguous table qualification change");
  function dependencies(schema: Schema, reverse: boolean) {
    const tables = new Map<string, Change>();
    const objects = new Map<string, Change[]>();
    const groups = new Map<string, Change[]>();
    const connect = (source: Change | undefined, dest: Change) => {
      if (!source) return;
      if (!reverse) edge(source, dest);
      else if (source.kind === "drop" || dest.kind === "drop")
        edge(dest, source);
    };
    function register(
      table: string[],
      type: string,
      name: string,
      change: Change,
    ) {
      const id = key([table, type, name]);
      if (!objects.has(id)) objects.set(id, []);
      objects.get(id)!.push(change);
    }
    for (const c of changes) {
      if (c.kind === (reverse ? "add" : "drop")) continue;
      const table = key(c.table);
      if (!groups.has(table)) groups.set(table, []);
      groups.get(table)!.push(c);
      if (c.object === "table") tables.set(table, c);
      if (
        target?.dialect === "mysql" &&
        c.object === "partition" &&
        c.name?.[0] === "partitionBy"
      ) {
        const layout = (reverse ? c.before : c.after) as NonNullable<
          CreateTable["partitionBy"]
        >;
        register(c.table, "PartitionKey", layout.strategy, c);
      }
      if (c.object === "column" || c.object === "index")
        register(
          c.table,
          c.object === "column" ? "Column" : "Index",
          c.name!.join("."),
          c,
        );
      if (c.object === "column" && c.kind !== "alter") {
        // Inline constraints on new or removed columns travel with the column.
        const node = (reverse ? c.before : c.after) as Column;
        for (const inline of node.constraints)
          if (inline.name) register(c.table, inline.kind, inline.name, c);
      }
      if (c.object === "constraint") {
        const node = (reverse ? c.before : c.after) as Constraint;
        register(
          c.table,
          node.kind,
          node.name ?? (node.kind === "Check" ? "CHECK" : node.kind),
          c,
        );
      }
    }
    if (target) {
      const pg = target.dialect === "postgresql";
      const occupied = new Set<string>();
      function claim(
        table: string[],
        family: string,
        name: string,
        change?: Change,
      ) {
        const id = key([
          table.slice(0, -1),
          family,
          pg ? name : name.toLowerCase(),
        ]);
        if (occupied.has(id))
          throw new MigrationReviewError("Schema name collision for " + name);
        occupied.add(id);
        if (!change) return;
        if (reverse) released.set(id, change);
        else connect(released.get(id), change);
      }
      const namedKeys = (t: CreateTable) =>
        [
          ...t.constraints,
          ...t.columns.flatMap((col) => col.constraints),
        ].filter(
          (c) =>
            c.name &&
            (pg
              ? c.kind === "PrimaryKey" || c.kind === "Unique"
              : c.kind === "ForeignKey" || c.kind === "Check"),
        );
      for (const t of schema.tables) {
        const table = t.name,
          owner = tables.get(key(table));
        if (pg) claim(table, "relation", table.at(-1)!, owner);
        // Declarative children inherit key definitions, but PostgreSQL
        // allocates the child index name independently.
        const parent = t.partitionOf && schema.getTable(t.partitionOf.parent);
        const inherited = new Set(
          parent ? namedKeys(parent).map((c) => c.name) : [],
        );
        for (const c of namedKeys(t)) {
          if (inherited.has(c.name)) continue;
          claim(
            table,
            pg ? "relation" : c.kind,
            c.name!,
            owner ?? objects.get(key([table, c.kind, c.name]))?.[0],
          );
        }
      }
      if (pg)
        for (const index of schema.indexes) {
          // DROP TABLE removes its indexes implicitly. The renderer omits
          // individual DROP INDEX statements for those indexes.
          const owner = reverse ? tables.get(key(index.table)) : undefined;
          claim(
            index.table,
            "relation",
            index.name.at(-1)!,
            owner ??
              objects.get(
                key([index.table, "Index", index.name.join(".")]),
              )?.[0],
          );
        }
    }
    for (const t of schema.tables) {
      const id = key(t.name),
        owner = tables.get(id);
      const members = groups.get(id);
      if (!members) continue;
      for (const c of members) connect(owner, c);
      if (t.partitionOf && owner)
        connect(tables.get(key(t.partitionOf.parent)), owner);
      // SQL ADD COLUMN appends by default. Reordering additions can silently
      // change SELECT * and positional inserts even when types are identical.
      if (!reverse) {
        let previous: Change | undefined;
        for (const col of t.columns) {
          const current = objects.get(key([t.name, "Column", col.name]))?.[0];
          if (current?.kind === "add") {
            connect(previous, current);
            previous = current;
          }
        }
      }
    }
    const graph = schema.dependencyGraph;
    for (const node of graph.nodes) {
      if (!groups.has(key(node.table))) continue;
      const dests = objects.get(key([node.table, node.kind, node.name]));
      if (!dests) continue;
      for (const dep of graph.dependenciesOf(node.id)) {
        if (dep.kind !== "Column") continue;
        const sources = objects.get(key([dep.table, "Column", dep.name])) ?? [];
        for (const dest of dests) {
          connect(tables.get(key(dep.table)), dest);
          for (const source of sources) connect(source, dest);
        }
      }
    }
    // Index-backed foreign keys need a constraint or unique index in
    // addition to the referenced columns. Ignore unrelated keys to avoid
    // fabricating cycles when two tables reference one another.
    if (!schema.relationships.length) return;
    const primary = new Map<string, string[]>();
    for (const t of schema.tables) {
      for (const c of [
        ...t.constraints,
        ...t.columns.flatMap((column) => column.constraints),
      ])
        if (c.kind === "PrimaryKey") primary.set(key(t.name), c.columns);
    }
    const inline = new Set(
      schema.indexes.filter((i) => i.inline).map((i) => key([i.table, i.name])),
    );
    const deferred = deferredForeignKeys(schema, changes, reverse);
    for (const fk of schema.relationships) {
      if (deferred.has(foreignId(fk.from, fk))) continue;
      const parent = key(fk.table),
        child = key(fk.from);
      // A self FK vanishes with its table, including its supporting indexes.
      if (reverse && child === parent && tables.get(child)?.kind === "drop")
        continue;
      const references = fk.references.length
        ? fk.references
        : (primary.get(parent) ?? []);
      const matches = (names: (string | null)[]) =>
        names.length === references.length &&
        references.every((n) => names.includes(n));
      for (const dest of groups.get(child) ?? []) {
        const value = (reverse ? dest.before : dest.after) as Constraint;
        if (
          dest.object !== "table" &&
          !(
            dest.object === "constraint" &&
            value.kind === "ForeignKey" &&
            value.name === fk.name &&
            key(value.table) === parent &&
            key(value.columns) === key(fk.columns)
          ) &&
          !(dest.object === "column" && fk.columns.includes(dest.name![0]))
        )
          continue;
        connect(tables.get(parent), dest);
        for (const candidate of groups.get(parent) ?? []) {
          const node = (reverse ? candidate.before : candidate.after) as
            Constraint | CreateIndex;
          if (candidate.object === "index" && node.kind === "CreateIndex") {
            // A MySQL inline index ships with CREATE TABLE itself.
            if (
              inline.has(key([fk.table, candidate.name])) &&
              tables.has(parent)
            )
              continue;
            if (node.unique && matches(node.columns.map((c) => c.name)))
              connect(candidate, dest);
          } else if (
            (candidate.object === "constraint" &&
              (node.kind === "Unique" || node.kind === "PrimaryKey") &&
              matches(node.columns)) ||
            (candidate.object === "column" &&
              references.includes(candidate.name![0]))
          )
            connect(candidate, dest);
        }
      }
    }
  }
  // MySQL checks every unique key at the PARTITION BY statement boundary.
  // Include dropped keys too, since they are absent from the target graph.
  if (target?.dialect === "mysql") {
    const additions = new Map<string, Change>();
    const removals = new Map<string, Change>();
    for (const c of changes)
      if (c.object === "partition" && c.name?.[0] === "partitionBy") {
        if (c.kind === "add") additions.set(key(c.table), c);
        if (c.kind === "drop") removals.set(key(c.table), c);
      }
    for (const c of changes) {
      if (c.object !== "constraint" && c.object !== "index") continue;
      const removal = removals.get(key(c.table));
      if (removal) edge(removal, c);
      const partition = additions.get(key(c.table));
      if (partition) edge(c, partition);
    }
  }
  for (const [drop, add] of constraintPairs) edge(drop, add);
  dependencies(before, true);
  dependencies(after, false);
  for (const c of changes) {
    const previous = releasedPrimary.get(key(c.table));
    if (
      previous &&
      c.object === "constraint" &&
      c.kind === "add" &&
      (c.after as Constraint).kind === "PrimaryKey"
    ) {
      edge(previous, c);
      // MySQL renders DROP + ADD PRIMARY KEY at the ADD node. Dropping
      // a key column earlier can implicitly remove the pending primary key.
      if (target?.dialect === "mysql")
        for (const dependent of next.get(previous)!)
          if (dependent.object === "column" && dependent.kind === "drop")
            edge(c, dependent);
    }
  }
  // A batched replacement starts at the first new key column. Wait for
  // foreign keys on the old primary to be released before starting it.
  if (target?.dialect === "mysql" && releasedPrimary.size) {
    for (const c of changes) {
      if (c.object !== "column" || c.kind !== "add") continue;
      const old = releasedPrimary.get(key(c.table));
      if (
        old &&
        [...next.get(c)!].some(
          (d) =>
            d.object === "constraint" &&
            (d.after as Constraint)?.kind === "PrimaryKey",
        )
      )
        edge(old, c);
    }
  }
  const ordered = changes.filter((c) => !degree.get(c));
  for (const c of ordered) {
    for (const target of next.get(c)!) {
      const remaining = degree.get(target)! - 1;
      degree.set(target, remaining);
      if (!remaining) ordered.push(target);
    }
  }
  if (ordered.length !== changes.length)
    throw new Error("Cyclic schema dependencies require manual review");
  return ordered;
}
