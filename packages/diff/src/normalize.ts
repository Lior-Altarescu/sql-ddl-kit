import type { DiffOptions } from "./analysis.js";
import { MigrationReviewError } from "./review-error.js";
import { getCollations } from "sql-ddl-kit";
import { normalizeIdentityOptions } from "./pg-identity.js";
import type {
  Constraint,
  DataType,
  Expression,
  Schema,
  Target,
} from "sql-ddl-kit";

// Only aliases with the same storage and comparison semantics belong here.
// In particular, PostgreSQL SERIAL and MySQL SERIAL have side effects.
const common = {
  INTEGER: "INT",
  INT4: "INT",
  INT2: "SMALLINT",
  INT8: "BIGINT",
  CHARACTER: "CHAR",
  "CHARACTER VARYING": "VARCHAR",
  "CHAR VARYING": "VARCHAR",
};
const pgAliases = new Map(
  Object.entries({
    ...common,
    DEC: "NUMERIC",
    DECIMAL: "NUMERIC",
    BOOL: "BOOLEAN",
    "BIT VARYING": "VARBIT",
    FLOAT4: "REAL",
    FLOAT8: "DOUBLE PRECISION",
    SERIAL2: "SMALLSERIAL",
    SERIAL4: "SERIAL",
    SERIAL8: "BIGSERIAL",
  }),
);
const mysqlAliases = new Map(
  Object.entries({
    ...common,
    INT1: "TINYINT",
    INT3: "MEDIUMINT",
    MIDDLEINT: "MEDIUMINT",
    FIXED: "DECIMAL",
    DEC: "DECIMAL",
    NUMERIC: "DECIMAL",
    "DOUBLE PRECISION": "DOUBLE",
    FLOAT4: "FLOAT",
    FLOAT8: "DOUBLE",
  }),
);

function mysqlModifier(value: string) {
  if (!/^[a-z0-9_\s]+$/i.test(value)) return value;
  return value
    .toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/^CHARACTER SET /, "CHARSET ");
}

function normalizeType(
  type: DataType,
  target: Target,
  hasSessionChanges: boolean,
) {
  const input = type.name.toUpperCase().replace(/\s+/g, " ");
  const args = type.arguments;
  if (target.dialect === "mysql") {
    type.name = mysqlAliases.get(input) ?? input;
    if (input === "REAL" && !hasSessionChanges)
      type.name = /(^|,)\s*(REAL_AS_FLOAT|ANSI)\s*(,|$)/i.test(
        String(target.sqlMode),
      )
        ? "FLOAT"
        : "DOUBLE";
    if (input === "BOOL" || input === "BOOLEAN") {
      type.name = "TINYINT";
      args.push("1");
    }
    // SHOW CREATE omits integer display widths except TINYINT(1) and ZEROFILL.
    if (
      /^(TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT)$/.test(type.name) &&
      args.length === 1 &&
      !(type.name === "TINYINT" && args[0] === "1") &&
      !type.modifiers.some((m) => /^zerofill$/i.test(m))
    )
      args.length = 0;
    if (!args.length) {
      if (type.name === "DECIMAL") args.push("10");
      if (["TIME", "DATETIME", "TIMESTAMP"].includes(type.name)) args.push("0");
      if (type.name === "BINARY") args.push("1");
    }
    type.modifiers = type.modifiers.map(mysqlModifier);
    if (type.modifiers.length === 1 && type.modifiers[0] === "SIGNED")
      type.modifiers = [];
  } else {
    type.name = pgAliases.get(input) ?? input;
    if (input === "FLOAT") {
      type.name = Number(args[0]) <= 24 ? "REAL" : "DOUBLE PRECISION";
      args.length = 0;
    }
    if (
      (input === "TIME" || input === "TIMESTAMP") &&
      /^WITH(?:OUT)?\s+TIME\s+ZONE$/i.test(type.modifiers[0])
    ) {
      if (/^WITH\s+TIME\s+ZONE$/i.test(type.modifiers[0])) type.name += "TZ";
      type.modifiers.shift();
    }
  }
  if ((type.name === "DECIMAL" || type.name === "NUMERIC") && args.length === 1)
    args.push("0");
  if ((type.name === "CHAR" || type.name === "BIT") && !args.length)
    args.push("1");
}

// A COLLATE clause identifies its character set. SHOW CREATE may spell
// out both after MODIFY. A charset alone selects its own default collation,
// which need not be the table collation.
const mysqlCharsets = new Map(
  getCollations({ dialect: "mysql" }).map((c) => [
    c.name.toUpperCase(),
    c.charset.toUpperCase(),
  ]),
);
export function mysqlEncoding(type: DataType) {
  let charset, collation;
  for (const modifier of type.modifiers) {
    const match =
      /^(CHARACTER SET|CHARSET|COLLATE)\s+(['"`]?)([a-z0-9_]+)\2$/i.exec(
        modifier,
      );
    if (!match) return;
    if (match[1].toUpperCase() === "COLLATE") {
      if (collation) return;
      collation = match[3].toUpperCase();
    } else {
      if (charset) return;
      charset = match[3].toUpperCase();
    }
  }
  if (!collation) return;
  const effective = mysqlCharsets.get(collation);
  if (!effective || (charset && charset !== effective)) return;
  return { charset: effective, collation };
}
// An explicit charset selects its own default, even when the database
// uses a different collation for that same charset.
export function charsetDefaults(
  input: DiffOptions["mysqlCharsetDefaultCollations"],
) {
  const result = new Map<string, string>();
  for (const [key, value] of Object.entries(input ?? {})) {
    const charset = key.toUpperCase();
    const collation = value.toUpperCase();
    if (mysqlCharsets.get(collation) !== charset || result.has(charset))
      throw new TypeError("Invalid MySQL default collation for " + key);
    result.set(charset, collation);
  }
  return result;
}

export function mysqlDesiredOptions(
  before: Schema,
  after: Schema,
  options: DiffOptions,
  defaults: Map<string, string>,
): Schema {
  const policy = options.mysqlOmittedTableOptions;
  if (
    policy !== undefined &&
    !["preserve", "resetToDefaults", "requireReview"].includes(policy)
  )
    throw new TypeError("Invalid mysqlOmittedTableOptions");
  const db = options.mysqlTableDefaults;
  const counter = options.mysqlAutoIncrement;
  if (
    counter !== undefined &&
    !["ignore", "increaseOnly", "requireReview"].includes(counter)
  )
    throw new TypeError("Invalid mysqlAutoIncrement");
  if (
    !db &&
    !policy &&
    !defaults.size &&
    !counter &&
    !before.tables.some((t) => t.options.AUTO_INCREMENT)
  )
    return after;
  const charset = db?.charset?.toUpperCase();
  const collation = db?.collation?.toUpperCase();
  const engine = db?.engine?.toUpperCase();
  if (
    (engine && !/^[A-Z0-9_]+$/.test(engine)) ||
    (charset && !/^[A-Z0-9_]+$/.test(charset)) ||
    (collation &&
      (!mysqlCharsets.has(collation) ||
        (charset && mysqlCharsets.get(collation) !== charset)))
  )
    throw new TypeError("Invalid mysqlTableDefaults");
  const verified: Record<string, string | undefined> = {
    ENGINE: engine,
    CHARSET: charset ?? (collation && mysqlCharsets.get(collation)),
    COLLATE: collation,
  };
  const tables = after.tables.map((t) => {
    const left = before.getTable(t.name);
    if (!left) return t;
    const current = left.options;
    const out = { ...t.options };
    // SHOW CREATE reports a moving next id. Preserve it on omission, and
    // compare explicit seeds as integers even beyond Number.MAX_SAFE_INTEGER.
    const live = current.AUTO_INCREMENT;
    const seed = out.AUTO_INCREMENT;
    if (counter === "ignore") {
      if (live) out.AUTO_INCREMENT = live;
      else delete out.AUTO_INCREMENT;
    } else if (live !== seed && (live || seed)) {
      if (counter === "requireReview")
        throw new MigrationReviewError(
          "Changing MySQL AUTO_INCREMENT",
          t.name.join("."),
        );
      if (live && !seed) out.AUTO_INCREMENT = live;
      else if (live && seed && BigInt(seed) < BigInt(live)) {
        if (counter !== "increaseOnly")
          throw new MigrationReviewError(
            "Lowering MySQL AUTO_INCREMENT",
            t.name.join("."),
          );
        out.AUTO_INCREMENT = live;
      }
    }
    const omittedEncoding = !out.CHARSET && !out.COLLATE;
    if (out.COLLATE && !out.CHARSET) {
      const implied = mysqlCharsets.get(out.COLLATE.toUpperCase());
      if (implied) out.CHARSET = implied;
    }
    if (out.CHARSET && !out.COLLATE) {
      const value = defaults.get(out.CHARSET.toUpperCase());
      if (value) out.COLLATE = value;
    }
    for (const [key, previous] of Object.entries(current)) {
      if (Object.hasOwn(out, key)) continue;
      if ((key === "CHARSET" || key === "COLLATE") && !omittedEncoding)
        continue;
      if (policy === "preserve") {
        out[key] = previous;
        continue;
      }
      const value = verified[key];
      if (
        value &&
        (previous.toUpperCase() === value || policy === "resetToDefaults")
      )
        out[key] = value;
      else if (policy === "requireReview" || value)
        throw new MigrationReviewError(
          "Resetting a table option " + key,
          t.name.join("."),
        );
      else if (policy === "resetToDefaults" && key === "COMMENT")
        out.COMMENT = "''";
    }
    return { ...t, options: out };
  });
  const byTable = new Map(after.tables.map((t, i) => [t, tables[i]]));
  return {
    ...after,
    tables,
    getTable(name) {
      const t = after.getTable(name);
      return t && byTable.get(t);
    },
  };
}

function normalizeEncoding(
  type: DataType,
  options: Record<string, string>,
  defaults: Map<string, string>,
) {
  const charset =
    type.modifiers.length === 1 &&
    /^CHARSET ([A-Z0-9_]+)$/.exec(type.modifiers[0]);
  if (charset) {
    const selected =
      defaults.get(charset[1]) ??
      (charset[1] === "UTF8MB4" ? "UTF8MB4_0900_AI_CI" : undefined);
    if (
      selected &&
      (defaults.has(charset[1]) ||
        (options.COLLATE === selected && options.CHARSET === charset[1]))
    )
      type.modifiers = ["COLLATE " + selected];
  }
  const encoding = mysqlEncoding(type);
  if (!encoding) return;
  type.modifiers =
    options.COLLATE === encoding.collation &&
    (!options.CHARSET || options.CHARSET === encoding.charset)
      ? []
      : ["COLLATE " + encoding.collation];
}

// Compare exact decimal digits. Rounding through Number can hide BIGINT
// changes. Keep grouped expressions, bit literals and string columns intact.
function numericDefault(tree: Expression): Expression {
  let value = tree;
  let sign = "";
  if (
    tree.kind === "Unary" &&
    (tree.operator === "-" || tree.operator === "+")
  ) {
    sign = tree.operator;
    value = tree.operand;
  }
  if (value.kind !== "Literal") return tree;
  let text = value.text;
  if (!sign && text.startsWith("'") && text.endsWith("'"))
    text = text.slice(1, -1);
  else if (text === "TRUE" || text === "FALSE")
    text = text === "TRUE" ? "1" : "0";
  const match = /^([+-]?)([0-9]*)(?:\.([0-9]*))?$/.exec(sign + text);
  if (!match || !(match[2] || match[3])) return tree;
  const whole = match[2].replace(/^0+/, "") || "0";
  const digits = match[3] ?? "";
  let end = digits.length;
  while (end && digits[end - 1] === "0") end--;
  const fraction = digits.slice(0, end);
  const negative = match[1] === "-" && (whole !== "0" || fraction);
  return {
    ...value,
    text: (negative ? "-" : "") + whole + (fraction ? "." + fraction : ""),
  };
}

// SHOW CREATE discards NO ACTION and prints DELETE before UPDATE.
function mysqlActions(actions: string) {
  return actions
    .toUpperCase()
    .replace(/\s+/g, " ")
    .split(/ (?=ON )/)
    .filter((a) => !/^ON (UPDATE|DELETE) NO ACTION$/.test(a))
    .sort()
    .join(" ");
}

// MySQL distinguishes parenthesized expression defaults from constants.
function normalizeConstraint(
  c: Constraint,
  target: Target,
  sessionChanges: boolean,
  columns?: ReadonlyMap<string, string>,
) {
  if (target.dialect === "mysql" && c.kind === "ForeignKey")
    c.actions = mysqlActions(c.actions);
  if (c.kind === "Identity") c.options = normalizeIdentityOptions(c.options);
  if (
    c.kind === "ForeignKey" ||
    c.kind === "PrimaryKey" ||
    c.kind === "Unique"
  ) {
    if (c.deferrable === false) delete c.deferrable;
    if (c.initiallyDeferred === false) delete c.initiallyDeferred;
  }
  if (c.kind === "PrimaryKey" && c.parts) {
    c.parts = c.parts.map((p) => ({
      ...p,
      order: p.order?.toUpperCase() === "DESC" ? "DESC" : null,
    }));
    if (c.parts.every((p) => p.name !== null && !p.order && !p.prefix))
      delete c.parts;
  }
  if (c.kind === "Generated" && c.storage === null) c.storage = "virtual";
  if (!("tree" in c)) return;
  const mysql = target.dialect === "mysql";
  if (mysql && (c.kind === "Default" || c.kind === "OnUpdate")) {
    const tree = c.tree;
    if (
      (tree.kind === "Call" || (tree.kind === "Reference" && !tree.quoted)) &&
      tree.name.length === 1 &&
      /^(current_timestamp|localtimestamp|localtime|now)$/i.test(
        tree.name[0],
      ) &&
      (tree.kind === "Call" || !/^now$/i.test(tree.name[0]))
    ) {
      const args = tree.kind === "Call" ? tree.args : [];
      c.tree = {
        kind: "Call",
        name: ["current_timestamp"],
        args:
          args.length === 1 &&
          args[0].kind === "Literal" &&
          args[0].text === "0"
            ? []
            : args,
        start: tree.start,
        end: tree.end,
      };
    }
  }
  const implicitUtf8 =
    (c.kind === "Generated" || c.kind === "Check") &&
    implicitUtf8Literals(target, sessionChanges);
  c.tree = visit(
    c.tree,
    mysql,
    mysql && c.kind === "Default",
    implicitUtf8,
    c.kind === "Generated" || c.kind === "Check" ? columns : undefined,
  );
}

// SHOW CREATE adds introducers in generated columns, checks and functional keys.
function implicitUtf8Literals(target: Target, sessionChanges: boolean) {
  return (
    target.dialect === "mysql" &&
    !sessionChanges &&
    (target.connectionCharacterSet ?? "utf8mb4").toLowerCase() === "utf8mb4" &&
    (!target.connectionCollation ||
      /^utf8mb4_0900_ai_ci$/i.test(target.connectionCollation))
  );
}

// The parser already folds unquoted names according to the dialect. Retain
// quote distinctions for bare SQL functions, which can also be column names.
export function specialReference(name: string) {
  return /^(current_.*|utc_(date|time|timestamp)|localtime(stamp)?|session_user|system_user|user|value|sysdate)$/i.test(
    name,
  );
}
// Precedence is already encoded by Binary nodes. Preserve parentheses that
// separate chained subscripts, e.g. (a[1:2])[1] has different slice semantics.
function visit(
  e: Expression,
  mysql: boolean,
  preserveGroup = false,
  implicitUtf8 = false,
  columns?: ReadonlyMap<string, string>,
): Expression {
  const child = (expr: Expression, grouped = false) =>
    visit(expr, mysql, grouped, implicitUtf8, columns);
  while (!preserveGroup && e.kind === "Group") e = e.items[0];
  // Bind unqualified identifiers against the local table. Keep bare
  // functions such as CURRENT_DATE distinct even with a namesake column.
  if (e.kind === "Reference") {
    const name = e.name[0];
    const declared = e.name.length === 1 && columns?.get(name.toLowerCase());
    if (
      declared &&
      !/^(current_(date|time|timestamp|user|role)|utc_(date|time|timestamp)|localtime(stamp)?)$/i.test(
        name,
      )
    ) {
      e.name[0] = declared;
      e.quoted = false;
    } else if (e.quoted && !specialReference(name)) e.quoted = false;
  }
  // MySQL prints the built-in MOD(a,b) as (a % b). Retain operand order
  // and grouping encoded in the tree, and leave qualified routines alone.
  if (
    mysql &&
    e.kind === "Call" &&
    e.name.length === 1 &&
    /^mod$/i.test(e.name[0]) &&
    e.args.length === 2
  ) {
    e = {
      kind: "Binary",
      operator: "%",
      left: e.args[0],
      right: e.args[1],
      start: e.start,
      end: e.end,
    };
  }
  if (mysql && e.kind === "Cast" && e.dataType.builtIn)
    e.dataType.name = e.dataType.name.toUpperCase();
  // SHOW CREATE expands MySQL JSON arrows into built-in calls.
  if (
    mysql &&
    e.kind === "Binary" &&
    (e.operator === "->" || e.operator === "->>")
  ) {
    const { start, end, jsonPaths } = e;
    const extract: Expression = {
      kind: "Call",
      name: ["json_extract"],
      args: [e.left, e.right],
      start,
      end,
      ...(jsonPaths && { jsonPaths }),
    };
    e =
      e.operator === "->"
        ? extract
        : { kind: "Call", name: ["json_unquote"], args: [extract], start, end };
  }
  if (e.kind === "Call") {
    // MySQL routine names are case-insensitive, but a database qualifier
    // can be case-sensitive. PostgreSQL quoted routine names stay exact.
    const last = e.name.length - 1;
    if (mysql && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.name[last]))
      e.name[last] = e.name[last].toLowerCase();
    e.args = e.args.map((x) => child(x));
  }
  if ("operand" in e) e.operand = child(e.operand, e.kind === "Subscript");
  if ("items" in e) e.items = e.items.map((x) => child(x));
  if (e.kind === "Subscript") e.index = child(e.index);
  if (e.kind === "Case") {
    if (e.subject) e.subject = child(e.subject);
    for (const b of e.branches) {
      b.when = child(b.when);
      b.then = child(b.then);
    }
    if (e.otherwise) e.otherwise = child(e.otherwise);
  }
  if (
    implicitUtf8 &&
    e.kind === "Literal" &&
    /^_utf8mb4'(?:[^']|'')*'$/i.test(e.text)
  )
    e.text = e.text.slice("_utf8mb4".length);
  if (e.kind === "Literal" && /^(true|false|null)$/i.test(e.text))
    e.text = e.text.toUpperCase();
  if (e.kind === "Binary") {
    if (mysql && e.operator === "MOD") e.operator = "%";
    if (e.operator === "!=") e.operator = "<>";
    e.left = child(e.left);
    e.right = child(e.right);
    if (e.escape) e.escape = child(e.escape);
  }
  return e;
}

/** Comparison-only projection. Keep source names and the original AST for DDL rendering. */
export function normalizeSchema(
  schema: Schema,
  target: Target,
  defaults = new Map<string, string>(),
): Schema {
  // Copy only the paths that normalization writes. In particular, visit()
  // edits expression descendants, so constraint trees need an isolated copy.
  const copyConstraint = (c: Constraint) =>
    "tree" in c ? structuredClone(c) : { ...c };
  const tables = schema.tables.map((table) => ({
    ...table,
    options: { ...table.options },
    constraints: table.constraints.map(copyConstraint),
    columns: table.columns.map((column) => ({
      ...column,
      dataType: {
        ...column.dataType,
        arguments: [...column.dataType.arguments],
        modifiers: [...column.dataType.modifiers],
      },
      constraints: column.constraints.map(copyConstraint),
    })),
  }));
  const indexes = schema.indexes.map((index) => ({
    ...index,
    columns: index.columns.map((part) => ({ ...part })),
  }));
  const implicitUtf8 = implicitUtf8Literals(
    target,
    schema.sessionChanges.length > 0,
  );
  const bindings = new Map<string, Map<string, string>>();
  if (target.dialect === "mysql") {
    for (const table of tables)
      bindings.set(
        JSON.stringify(table.name),
        new Map(table.columns.map((col) => [col.name.toLowerCase(), col.name])),
      );
  }
  const lookup = new Map(schema.tables.map((t, i) => [t, tables[i]]));
  for (const index of indexes) {
    const mysql = target.dialect === "mysql";
    if (index.where) index.where = visit(structuredClone(index.where), mysql);
    for (const part of index.columns) {
      if (part.expression)
        part.expression = visit(
          structuredClone(part.expression),
          mysql,
          false,
          implicitUtf8,
          bindings.get(JSON.stringify(index.table)),
        );
    }
    if (target.dialect === "postgresql" && index.method === "btree")
      delete index.method;
    if (index.method || index.fulltext) continue;
    for (const part of index.columns) {
      if (part.order)
        part.order = part.order.toUpperCase() === "ASC" ? null : "DESC";
      if (part.nulls === (part.order === "DESC" ? "FIRST" : "LAST"))
        delete part.nulls;
    }
  }
  // search_path can place a user-defined domain (including one called int4)
  // ahead of pg_catalog. Keep both the raw name and its explicit defaults.
  const shadowed = new Set<string>();
  if (target.dialect === "postgresql") {
    for (const type of [...schema.domains, ...schema.types])
      shadowed.add(type.name.at(-1)!);
    for (const type of target.catalogTypes ?? []) shadowed.add(type.name);
    for (const plugin of target.plugins ?? [])
      for (const type of plugin.types) shadowed.add(type.name);
  }
  for (const t of tables) {
    const columns = bindings.get(JSON.stringify(t.name));
    if (target.dialect === "mysql") {
      if (t.partitionBy) {
        const by = (t.partitionBy = structuredClone(t.partitionBy));
        by.keys = by.keys.map((e) => visit(e, true, false, false, columns));
        if (by.subpartition)
          by.subpartition.keys = by.subpartition.keys.map((e) =>
            visit(e, true, false, false, columns),
          );
        for (const part of by.partitions ?? []) {
          for (const item of [part, ...(part.subpartitions ?? [])]) {
            if (
              item.options.ENGINE &&
              item.options.ENGINE.toUpperCase() ===
                t.options.ENGINE?.toUpperCase()
            )
              delete item.options.ENGINE;
          }
        }
      }
      for (const k of ["ENGINE", "CHARSET", "COLLATE", "ROW_FORMAT"]) {
        if (t.options[k]) t.options[k] = mysqlModifier(t.options[k]);
      }
    }
    if (target.dialect === "mysql") {
      const implied = mysqlCharsets.get(t.options.COLLATE);
      if (!t.options.CHARSET && implied) t.options.CHARSET = implied;
      const selected = defaults.get(t.options.CHARSET);
      if (!t.options.COLLATE && selected) t.options.COLLATE = selected;
    }
    if (target.dialect === "mysql" && t.options.ROW_FORMAT === "DEFAULT")
      delete t.options.ROW_FORMAT;
    const primary = new Set<string>();
    for (const c of t.constraints) {
      if (c.kind === "PrimaryKey")
        for (const name of c.columns) primary.add(name);
      normalizeConstraint(c, target, schema.sessionChanges.length > 0, columns);
    }
    for (const col of t.columns) {
      const builtin =
        col.dataType.builtIn &&
        /^[a-z0-9_\s]+$/i.test(col.dataType.name) &&
        !shadowed.has(col.dataType.name.toLowerCase());
      if (builtin)
        normalizeType(col.dataType, target, schema.sessionChanges.length > 0);
      if (builtin && target.dialect === "mysql")
        normalizeEncoding(col.dataType, t.options, defaults);
      if (col.visibility === "visible") delete col.visibility;
      const pk =
        primary.has(col.name) ||
        col.constraints.some((c) => c.kind === "PrimaryKey");
      const serial =
        target.dialect === "postgresql" &&
        builtin &&
        /^(smallserial|serial|bigserial)$/i.test(col.dataType.name);
      const nullable =
        !pk &&
        !serial &&
        !col.constraints.some((c) =>
          ["NotNull", "Identity", "AutoIncrement"].includes(c.kind),
        );
      col.constraints = col.constraints.filter((c) => {
        normalizeConstraint(
          c,
          target,
          schema.sessionChanges.length > 0,
          columns,
        );
        if (
          builtin &&
          target.dialect === "mysql" &&
          c.kind === "Default" &&
          /^(TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|DECIMAL|FLOAT|DOUBLE)$/.test(
            col.dataType.name,
          )
        )
          c.tree = numericDefault(c.tree);
        if (c.name) return true;
        if (
          c.kind === "NotNull" &&
          (pk || serial || col.constraints.some((k) => k.kind === "Identity"))
        )
          return false;
        if (c.kind === "Null" && nullable) return false;
        // A domain can supply its own default. DEFAULT NULL overrides it.
        if (
          c.kind === "Default" &&
          nullable &&
          builtin &&
          c.tree.kind === "Literal" &&
          c.tree.text === "NULL"
        )
          return false;
        return true;
      });
      // Catalog dumps and ALTER COLUMN can place a default after NOT NULL
      // even when the declaration put it first. Keep the expression intact.
      col.constraints = [
        ...col.constraints.filter((c) => c.kind !== "Default"),
        ...col.constraints.filter((c) => c.kind === "Default"),
      ];
    }
  }
  return {
    ...schema,
    relationships:
      target.dialect === "mysql"
        ? schema.relationships.map((fk) => ({
            ...fk,
            actions: mysqlActions(fk.actions),
          }))
        : schema.relationships,
    tables,
    indexes,
    getTable(name) {
      const source = schema.getTable(name);
      return source && lookup.get(source);
    },
  };
}
