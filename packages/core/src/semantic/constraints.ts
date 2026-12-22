import { mysqlSpatialType } from "../dialects/mysql-types.js";
import type { Column, Constraint, CreateTable, IndexPart } from "../ast.js";
import { children } from "../dependencies.js";
import type { Target } from "../dialects/index.js";
import { mysqlCollations } from "../dialects/settings.js";
import type { Span } from "../lexer.js";
import type { Expression } from "../parser/expression.js";
import type { buildSchema } from "../schema.js";
import type { Attributes } from "./attributes.js";
import type { Diagnostic } from "./validate.js";

type Meta = Attributes & { type: string };
type Key = Span & {
  parts: IndexPart[];
  unique: boolean;
  primary?: boolean;
  constraint?: boolean;
  partial?: boolean;
  method?: string;
  fulltext?: boolean;
  spatial?: boolean;
  name?: string;
};
// PostgreSQL heap.c checks parsed names as-is. InnoDB compares its hidden
// column names case-insensitively (dict_col_name_is_reserved).
const pgSystemColumns = new Set([
  "ctid",
  "xmin",
  "xmax",
  "cmin",
  "cmax",
  "tableoid",
]);
const innodbSystemColumns = new Set(["db_row_id", "db_trx_id", "db_roll_ptr"]);
const integer = /^(tinyint|smallint|mediumint|int|integer|bigint)$/;
const character = /^(?:national )?(?:n?var)?char(?:acter)?(?: varying)?$/;
const binary = /^(var)?binary$/;
const large = /(text|blob)$/;
const fixed = new Map(
  Object.entries({
    tinyint: 1,
    smallint: 2,
    mediumint: 3,
    int: 4,
    bigint: 8,
    year: 1,
    date: 3,
    time: 3,
    datetime: 5,
    timestamp: 4,
    float: 4,
    double: 8,
    "double precision": 8,
  }),
);
const generated = (c: Column) =>
  c.constraints.find((k) => k.kind === "Generated");
const virtual = (c: Column) =>
  generated(c)?.storage !== "stored" && !!generated(c);
const has = (c: Column, kind: Constraint["kind"]) =>
  c.constraints.some((k) => k.kind === kind);
const all = (t: CreateTable) => [
  ...t.constraints,
  ...t.columns.flatMap((c) => c.constraints),
];
function* refs(e: Expression): Generator<string> {
  if (e.kind === "Reference") yield e.name.at(-1)!;
  for (const child of children(e)) yield* refs(child);
}

// MySQL key limits apply to encoded data, excluding variable-length headers.
function bytes(c: Column, m: Meta, prefix?: number) {
  const [length = m.type === "decimal" ? 10 : 1, scale = 0] =
      c.dataType.arguments.map(Number),
    type = m.type;
  if (character.test(type) || binary.test(type) || large.test(type))
    return (
      (prefix ?? length) *
      (mysqlCollations.get(m.collation ?? "")?.maxBytes ?? 1)
    );
  if (type === "decimal") {
    const packed = (digits: number) =>
      Math.floor(digits / 9) * 4 + Math.ceil((digits % 9) / 2);
    return packed((length || 10) - scale) + packed(scale);
  }
  if (type === "bit") return Math.ceil(length / 8);
  if (type === "enum") return c.dataType.arguments.length > 255 ? 2 : 1;
  if (type === "set") return Math.ceil(c.dataType.arguments.length / 8);
  if (type === "float" && length > 24 && !scale) return 8;
  if (["time", "datetime", "timestamp"].includes(type))
    return (
      fixed.get(type)! + Math.ceil((Number(c.dataType.arguments[0]) || 0) / 2)
    );
  return fixed.get(type) ?? 0;
}

function compatible(child: Meta, parent: Meta, pg: boolean) {
  const a = child.domain?.base ?? child.type,
    b = parent.domain?.base ?? parent.type;
  if (!pg) {
    if (child.charset || parent.charset)
      return (
        child.collation === parent.collation &&
        (a === b || (character.test(a) && character.test(b)))
      );
    return a === b
      ? !integer.test(a) || child.unsigned === parent.unsigned
      : binary.test(a) && binary.test(b);
  }
  if (a === b) return true;
  if (integer.test(a) && integer.test(b)) return true;
  if (
    (integer.test(a) || a === "numeric") &&
    /^(numeric|real|double precision)$/.test(b)
  )
    return true;
  if (
    /^(real|double precision)$/.test(a) &&
    /^(real|double precision)$/.test(b)
  )
    return true;
  const text = /^(text|character|character varying)$/;
  if (text.test(a) && text.test(b)) return true;
  const date = /^(date|timestamp (with|without) time zone)$/;
  if (date.test(a) && date.test(b)) return true;
  return false;
}

export function constraintDiagnostics(
  db: ReturnType<typeof buildSchema>,
  target: Target,
  info: ReadonlyMap<Column, Meta>,
  strictAt: (node: Span) => boolean,
): Diagnostic[] {
  const pg = target.dialect === "postgresql",
    diagnostics: Diagnostic[] = [];
  const norm = (s: string) => (pg ? s : s.toLowerCase());
  const keys = new Map<string[], Key[]>();
  for (const table of db.tables) {
    const list: Key[] = [];
    for (const c of all(table)) {
      if (c.kind === "PrimaryKey" || c.kind === "Unique")
        list.push({
          start: c.start,
          end: c.end,
          parts: c.parts ?? c.columns.map((name) => ({ name, order: null })),
          unique: true,
          constraint: true,
          primary: c.kind === "PrimaryKey",
          name: c.name,
        });
    }
    keys.set(table.name, list);
  }
  for (const index of db.indexes)
    keys.get(index.table)!.push({
      start: index.start,
      end: index.end,
      parts: index.columns,
      unique: index.unique,
      partial: !!index.where,
      name: index.name.at(-1),
      method: index.method,
      fulltext: index.fulltext,
      spatial: index.spatial,
    });
  const named = (t: CreateTable, n: string) =>
    t.columns.find((c) => norm(c.name) === norm(n));
  for (const table of db.tables) {
    const list = keys.get(table.name)!,
      primary = list.find((k) => k.primary);
    const engine = table.options.ENGINE?.toLowerCase() ?? "innodb";
    const innodb = !pg && engine === "innodb";
    const maxKey = engine === "myisam" ? 1000 : 3072;
    const maxPart =
      innodb && /^(compact|redundant)$/i.test(table.options.ROW_FORMAT)
        ? 767
        : maxKey;
    const report = (
      at: Span,
      code: string,
      message: string,
      column?: string,
      warning = false,
    ) =>
      diagnostics.push({
        code,
        message,
        table: table.name.join("."),
        context: code.startsWith("INDEX_") ? "index" : "column",
        column,
        start: at.start,
        end: at.end,
        severity: warning ? "warning" : "error",
      });
    if (!pg && table.columns.every((c) => c.visibility === "invisible"))
      report(table, "NO_VISIBLE_COLUMN", "MySQL requires a visible column");
    const required = (col: Column) =>
      has(col, "NotNull") ||
      primary?.parts.some(
        (p) => p.name !== null && norm(p.name) === norm(col.name),
      );
    if (table.columns.length > (pg ? 1600 : innodb ? 1017 : 4096))
      report(
        table,
        "TOO_MANY_COLUMNS",
        "Table exceeds the server column limit",
      );
    if (innodb && list.filter((k) => !k.primary).length > 64)
      report(
        table,
        "INDEX_COUNT",
        "InnoDB supports at most 64 secondary indexes",
      );
    const indexNames = new Set<string>();
    for (const key of list) {
      if (key.primary && key !== primary)
        report(key, "MULTIPLE_PRIMARY_KEYS", "Only one primary key is allowed");
      if (key.name) {
        if (indexNames.has(norm(key.name)))
          report(
            key,
            "INDEX_DUPLICATE_NAME",
            "Duplicate index name " + key.name,
          );
        indexNames.add(norm(key.name));
      }
      if (key.parts.length > (pg ? 32 : 16))
        report(key, "INDEX_TOO_MANY_PARTS", "Index has too many key parts");
      if (
        pg &&
        key.unique &&
        key.method &&
        ["hash", "gin", "gist", "brin", "spgist", "hnsw", "ivfflat"].includes(
          key.method.toLowerCase(),
        )
      )
        report(
          key,
          "INDEX_UNIQUE_METHOD",
          "Unique indexes require a unique-capable access method",
        );
      if (key.spatial && (key.parts.length !== 1 || key.parts[0].name === null))
        report(key, "INDEX_SPATIAL_KEY", "SPATIAL requires exactly one column");
      const seen = new Set<string>();
      let total = 0;
      for (const part of key.parts) {
        if (part.name === null) continue;
        const col = named(table, part.name);
        if (!col) {
          report(
            key,
            "UNKNOWN_COLUMN",
            "Unknown key column " + part.name,
            part.name,
          );
          continue;
        }
        if ((!pg || key.primary || key.constraint) && seen.has(col.name))
          report(
            key,
            "INDEX_DUPLICATE_COLUMN",
            "Repeated key column " + col.name,
            col.name,
          );
        seen.add(col.name);
        const m = info.get(col)!;
        if (key.primary && has(col, "Null"))
          report(
            key,
            "NULL_PRIMARY_KEY",
            "A primary key cannot explicitly allow NULL",
            col.name,
          );
        if ((key.primary || (pg && key.constraint)) && virtual(col))
          report(
            key,
            "VIRTUAL_COLUMN_KEY",
            "This key cannot use a virtual generated column",
            col.name,
          );
        if (pg) {
          if (
            !part.operatorClass &&
            (!key.method || key.method === "btree") &&
            ["json", "xml"].includes(m.type)
          )
            report(
              key,
              "INDEX_NO_OPERATOR_CLASS",
              "No default B-tree operator class for " + m.type,
              col.name,
            );
          continue;
        }
        if (key.spatial) {
          if (
            !mysqlSpatialType(m.type) ||
            !required(col) ||
            part.prefix !== undefined
          )
            report(
              key,
              "INDEX_SPATIAL_COLUMN",
              "SPATIAL requires an unprefixed NOT NULL geometry column",
              col.name,
            );
          continue;
        }
        if (key.fulltext) {
          if (!character.test(m.type) && !m.type.endsWith("text"))
            report(
              key,
              "INDEX_FULLTEXT_TYPE",
              "FULLTEXT requires text columns",
              col.name,
            );
          continue;
        }
        if (["json", "vector"].includes(m.type))
          report(
            key,
            "INDEX_INVALID_TYPE",
            "Cannot index " + m.type + " directly",
            col.name,
          );
        if (large.test(m.type) && part.prefix === undefined) {
          report(
            key,
            "INDEX_PREFIX_REQUIRED",
            "A text or blob key requires a prefix",
            col.name,
          );
          continue;
        }
        if (
          part.prefix !== undefined &&
          !large.test(m.type) &&
          (!(character.test(m.type) || binary.test(m.type)) ||
            part.prefix > Number(col.dataType.arguments[0] ?? 1))
        )
          report(
            key,
            "INDEX_INVALID_PREFIX",
            "Invalid prefix length for " + col.name,
            col.name,
          );
        const size = bytes(col, m, part.prefix);
        // In permissive mode MySQL shortens oversized non-unique parts.
        if (size > maxPart && !key.unique && !strictAt(key)) {
          const width = mysqlCollations.get(m.collation ?? "")?.maxBytes ?? 1;
          total += maxPart - (maxPart % width);
          continue;
        }
        total += size;
        if (size > maxPart && maxPart < maxKey)
          report(
            key,
            "INDEX_TOO_WIDE",
            "Key part exceeds " + maxPart + " bytes",
            col.name,
          );
      }
      if (!pg && total > maxKey)
        report(
          key,
          "INDEX_TOO_WIDE",
          "Index needs " + total + " bytes, limit is " + maxKey,
        );
    }
    let auto = 0,
      row = 0,
      nullable = 0;
    for (const col of table.columns) {
      if (
        pg
          ? pgSystemColumns.has(col.name)
          : innodb && innodbSystemColumns.has(norm(col.name))
      )
        report(
          col,
          "RESERVED_SYSTEM_COLUMN",
          col.name +
            " conflicts with a " +
            (pg ? "PostgreSQL" : "hidden InnoDB") +
            " system column",
          col.name,
        );
      const m = info.get(col)!,
        def = col.constraints.find((c) => c.kind === "Default"),
        identity = has(col, "Identity"),
        inc = has(col, "AutoIncrement");
      if (identity || inc) {
        if (!integer.test(m.type))
          report(
            col,
            "INVALID_IDENTITY_TYPE",
            "Automatic numbering requires an integer",
            col.name,
          );
        if (def || has(col, "Null") || generated(col))
          report(
            col,
            "INVALID_IDENTITY_CONSTRAINT",
            "Conflicting automatic number constraint",
            col.name,
          );
      }
      if (generated(col) && def)
        report(
          col,
          "GENERATED_DEFAULT",
          "A generated column cannot have a default",
          col.name,
        );
      if (pg) continue;
      const update = col.constraints.find((c) => c.kind === "OnUpdate");
      if (update && generated(col))
        report(
          update,
          "GENERATED_ON_UPDATE",
          "A generated column cannot have an ON UPDATE clause",
          col.name,
        );
      if (inc) {
        const indexed = list.some((k) =>
          k.parts.some(
            (p, i) =>
              (!i || engine === "myisam") &&
              p.name !== null &&
              norm(p.name) === norm(col.name),
          ),
        );
        if (++auto > 1 || !indexed)
          report(
            col,
            "INVALID_AUTO_INCREMENT",
            "Only one indexed AUTO_INCREMENT column is allowed",
            col.name,
          );
      }
      if (required(col) && def?.expression.toUpperCase() === "NULL")
        report(
          def,
          "NULL_DEFAULT",
          "NULL default on a non-nullable column",
          col.name,
        );
      if (engine === "memory" && (large.test(m.type) || m.type === "json"))
        report(
          col,
          "UNSUPPORTED_STORAGE_TYPE",
          "MEMORY does not support " + m.type,
          col.name,
        );
      if (virtual(col)) continue;
      if (!required(col)) nullable++;
      if (large.test(m.type) || m.type === "json") row += 8;
      else {
        const size = bytes(col, m);
        row += size;
        if (/varchar|varbinary|varying/.test(m.type)) row += size > 255 ? 2 : 1;
      }
    }
    if (!pg && row + Math.ceil(nullable / 8) > 65535)
      report(table, "ROW_TOO_WIDE", "Maximum row size of 65535 bytes exceeded");
    const checked = new Set<string>(),
      storedInputs = new Set<string>();
    if (innodb) {
      for (const constraint of all(table))
        if (constraint.kind === "Check")
          for (const ref of refs(constraint.tree)) checked.add(norm(ref));
      for (const col of table.columns) {
        const g = generated(col);
        if (g?.storage === "stored")
          for (const ref of refs(g.tree)) storedInputs.add(norm(ref));
      }
    }
    const names = new Set<string>();
    for (const c of all(table)) {
      if (c.name) {
        const name = (pg ? "" : c.kind + ":") + norm(c.name);
        if (names.has(name))
          report(c, "DUPLICATE_CONSTRAINT", "Duplicate constraint " + c.name);
        names.add(name);
      }
      if (!pg && c.kind === "Check") {
        const owner = table.columns.find((col) => col.constraints.includes(c));
        for (const ref of new Set(refs(c.tree))) {
          const source = named(table, ref);
          if (source && owner && owner !== source)
            report(
              c,
              "CHECK_OTHER_COLUMN",
              "Column CHECK references " + ref,
              ref,
            );
          if (source && has(source, "AutoIncrement"))
            report(
              c,
              "CHECK_AUTO_INCREMENT",
              "CHECK cannot reference AUTO_INCREMENT",
              ref,
            );
        }
      }
      if (c.kind !== "ForeignKey" || (!pg && !innodb)) continue;
      const parent = db.getTable(c.table);
      if (!parent) {
        report(
          c,
          "UNKNOWN_TABLE",
          "Missing referenced table " + c.table.join("."),
        );
        continue;
      }
      const candidates = keys.get(parent.name)!;
      const refsTo = c.references.length
        ? c.references
        : (candidates.find((k) => k.primary)?.parts.map((p) => p.name!) ?? []);
      if (!refsTo.length) {
        report(c, "FK_NO_PRIMARY_KEY", "Referenced table has no primary key");
        continue;
      }
      if (refsTo.length !== c.columns.length) {
        report(c, "FK_ARITY", "Foreign key column counts differ");
        continue;
      }
      if (
        new Set(refsTo.map(norm)).size !== refsTo.length ||
        (!pg && new Set(c.columns.map(norm)).size !== c.columns.length)
      )
        report(c, "FK_DUPLICATE_COLUMN", "Repeated foreign key column");
      if (
        !candidates.some(
          (k) =>
            k.unique &&
            !k.partial &&
            k.parts.length === refsTo.length &&
            k.parts.every(
              (p, i) =>
                p.name !== null &&
                (!p.prefix ||
                  p.prefix ===
                    Number(named(parent, p.name)?.dataType.arguments[0])) &&
                (pg
                  ? refsTo.includes(p.name)
                  : norm(refsTo[i]) === norm(p.name)),
            ),
        )
      )
        report(
          c,
          "FK_NON_UNIQUE",
          "References must match a unique or primary key",
        );
      if (
        innodb &&
        parent.options.ENGINE &&
        parent.options.ENGINE.toLowerCase() !== engine
      )
        report(c, "FK_ENGINE", "Foreign keys require matching storage engines");
      if (
        /ON\s+DELETE[\s\S]*ON\s+DELETE|ON\s+UPDATE[\s\S]*ON\s+UPDATE/i.test(
          c.actions,
        )
      )
        report(c, "FK_DUPLICATE_ACTION", "Repeated foreign key action");
      for (const [i, n] of c.columns.entries()) {
        const child = named(table, n),
          dst = named(parent, refsTo[i]);
        if (!child || !dst) {
          report(
            c,
            "UNKNOWN_COLUMN",
            "Missing foreign key column " + (!child ? n : refsTo[i]),
            n,
          );
          continue;
        }
        const match = compatible(info.get(child)!, info.get(dst)!, pg);
        if (!match)
          report(
            c,
            "FK_TYPE_MISMATCH",
            "Cannot verify foreign key compatibility of " +
              n +
              " and " +
              refsTo[i],
            n,
            pg && !!(child.dataType.extension || dst.dataType.extension),
          );
        if (virtual(child) || virtual(dst))
          report(
            c,
            "FK_VIRTUAL_COLUMN",
            "Virtual generated columns cannot participate in foreign keys",
            n,
          );
        const writes = /ON\s+UPDATE\s+CASCADE|SET\s+NULL/i.test(c.actions);
        const setDefault = /SET\s+DEFAULT/i.test(c.actions);
        if (innodb && checked.has(norm(n)) && (writes || setDefault))
          report(
            c,
            "FK_CHECK_ACTION",
            "Referential action conflicts with a CHECK constraint",
            n,
          );
        if (
          innodb &&
          storedInputs.has(norm(n)) &&
          /CASCADE|SET\s+NULL/i.test(c.actions)
        )
          report(
            c,
            "FK_STORED_INPUT",
            "Referential action conflicts with a stored generated column",
            n,
          );
        if (generated(child) && (writes || (pg && setDefault)))
          report(
            c,
            "FK_GENERATED_ACTION",
            "Foreign key action writes a generated column",
            n,
          );
        if (innodb && required(child) && /SET\s+NULL/i.test(c.actions))
          report(c, "FK_SET_NULL", "SET NULL requires a nullable column", n);
      }
    }
  }
  return diagnostics;
}
