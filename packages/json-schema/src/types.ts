import {
  parseExpression,
  tokenize,
  type Constraint,
  type DataType,
  type Expression,
  type Schema,
} from "sql-ddl-kit";
import type { Options, Warn, JsonSchema } from "./model.js";
import { applyCheck } from "./checks.js";

const bits = new Map([
  ["tinyint", 8],
  ["int1", 8],
  ["smallint", 16],
  ["int2", 16],
  ["smallserial", 16],
  ["serial2", 16],
  ["mediumint", 24],
  ["middleint", 24],
  ["int3", 24],
  ["int", 32],
  ["integer", 32],
  ["int4", 32],
  ["serial4", 32],
  ["oid", 32],
  ["bigint", 64],
  ["int8", 64],
  ["bigserial", 64],
  ["serial8", 64],
  ["oid8", 64],
]);

// Generate a prefix alternative for each possible first digit below the limit.
// Decimal strings stay exact up to the SQL limit without converting through JS Number.
function through(limit: string) {
  const alternatives = ["[1-9][0-9]{0," + (limit.length - 2) + "}", limit];
  for (let i = 0; i < limit.length; i++) {
    const min = i === 0 ? 1 : 0;
    const max = Number(limit[i]) - 1;
    if (max < min) continue;
    const digit = max === min ? String(max) : "[" + min + "-" + max + "]";
    alternatives.push(
      limit.slice(0, i) + digit + "[0-9]{" + (limit.length - i - 1) + "}",
    );
  }
  return "(?:" + alternatives.join("|") + ")";
}
const unsigned64 = through("18446744073709551615");
const signed64 = through("9223372036854775807");
function integer(
  width: number,
  unsigned: boolean,
  options: Options,
  warn: Warn,
): JsonSchema {
  if (width === 64) {
    if (options.serialization?.bigint !== "integer")
      return {
        type: "string",
        pattern: unsigned
          ? "^(?:0|" + unsigned64 + ")$"
          : "^(?:0|-?" + signed64 + "|-9223372036854775808)$",
      };
    warn(
      "UNSAFE_INTEGER",
      "JSON number parsing can lose precision for 64-bit integers.",
    );
    // The exclusive upper power of two is exactly representable in JS.
    const limit = 2 ** (unsigned ? 64 : 63);
    return {
      type: "integer",
      minimum: unsigned ? 0 : -limit,
      exclusiveMaximum: limit,
    };
  }
  const magnitude = 2 ** (unsigned ? width : width - 1);
  return {
    type: "integer",
    minimum: unsigned ? 0 : -magnitude,
    maximum: magnitude - 1,
  };
}

// Number mode cannot reliably enforce fractional increments with multipleOf:
// valid decimal values such as 0.29 are not exact binary multiples of 0.01.
function decimalNumber(
  precision: number,
  scale: number,
  unsigned: boolean,
): JsonSchema {
  const size = 10 ** (precision - scale);
  if (!precision || !Number.isFinite(size)) return { type: "number" };
  if (precision > 15 && size) {
    return {
      type: "number",
      ...(unsigned ? { minimum: 0 } : { exclusiveMinimum: -size }),
      exclusiveMaximum: size,
    };
  }
  const max = Number("9".repeat(precision) + "e" + -scale);
  return { type: "number", minimum: unsigned ? 0 : -max, maximum: max };
}

function floating(
  type: DataType,
  name: string,
  unsigned: boolean,
  db: Schema,
  options: Options,
): JsonSchema {
  const mysql = options.dialect === "mysql";
  const [precision, scale] = type.arguments.map(Number);
  let single = name === "float4" || name === "real";
  if (name === "float")
    single = type.arguments.length === 1 ? precision <= 24 : mysql;
  if (mysql && name === "real") {
    const mode =
      db.sessionChanges
        .filter(
          (s) => s.key === "sql_mode" && s.start.offset < type.start.offset,
        )
        .at(-1)?.value ?? options.sqlMode;
    single = /(?:^|,)\s*(?:ANSI|REAL_AS_FLOAT)\s*(?:,|$)/i.test(String(mode));
  }
  // FLOAT(m,d) limits displayed decimal digits but remains binary32 even
  // when m is greater than 24. Apply whichever range is narrower.
  if (
    mysql &&
    type.arguments.length === 2 &&
    (!single || precision - scale <= 38)
  )
    return decimalNumber(precision, scale, unsigned);
  if (!single)
    return unsigned ? { type: "number", minimum: 0 } : { type: "number" };
  // MySQL checks FLT_MAX before rounding. PostgreSQL rounds to nearest
  // binary32 and also rejects a nonzero value that rounds down to zero.
  const max = 2 ** 128 - 2 ** (mysql ? 104 : 103);
  const schema = { type: "number", minimum: unsigned ? 0 : -max, maximum: max };
  if (mysql) return schema;
  return {
    ...schema,
    anyOf: [
      { const: 0 },
      { exclusiveMinimum: 2 ** -150 },
      { exclusiveMaximum: -(2 ** -150) },
    ],
  };
}

function decimal(
  args: string[],
  unsigned: boolean,
  options: Options,
  warn: Warn,
): JsonSchema {
  // MySQL normalizes both omitted precision and DECIMAL(0,0) to DECIMAL(10,0).
  const precision = Number(args[0]) || (options.dialect === "mysql" ? 10 : 0);
  const scale = Number(args[1] ?? 0);
  if (options.serialization?.decimal === "number") {
    warn(
      "DECIMAL_PRECISION",
      "Numeric serialization can round exact decimals.",
    );
    return decimalNumber(precision, scale, unsigned);
  }
  const sign = unsigned ? "" : "-?";
  // PostgreSQL NUMERIC supports a negative scale and a scale above precision.
  // Even PostgreSQL NUMERIC without a typmod has storage limits.
  let pattern = "(?:0|[1-9][0-9]{0,131071})(?:\\.[0-9]{1,16383})?";
  if (precision) {
    if (scale < 0)
      pattern = "(?:0|[1-9][0-9]{0," + (precision - 1) + "}0{" + -scale + "})";
    else if (scale > precision)
      pattern =
        "0(?:\\.(?:0{1," +
        (scale - precision) +
        "}|0{" +
        (scale - precision) +
        "}[0-9]{1," +
        precision +
        "}))?";
    else {
      const whole = precision - scale;
      pattern = whole ? "(?:0|[1-9][0-9]{0," + (whole - 1) + "})" : "0";
      if (scale) pattern += "(?:\\.[0-9]{1," + scale + "})?";
    }
  }
  return { type: "string", pattern: "^" + sign + pattern + "$" };
}

function labels(raw: string[], options: Options, db: Schema, offset: number) {
  const mysql = options.dialect === "mysql";
  const key = mysql ? "sql_mode" : "standard_conforming_strings";
  const setting = db.sessionChanges
    .filter((change) => change.key === key && change.start.offset < offset)
    .at(-1)?.value;
  const escapes = mysql
    ? !String(setting ?? options.sqlMode)
        .toUpperCase()
        .split(",")
        .includes("NO_BACKSLASH_ESCAPES")
    : setting === undefined
      ? options.standardConformingStrings === false
      : /^(off|false|0)$/i.test(setting);
  const escapeChars: Record<string, string> = {
    "0": "\0",
    b: "\b",
    n: "\n",
    r: "\r",
    t: "\t",
    Z: "\x1a",
  };
  return [
    ...new Set(
      raw.map((value) => {
        let text = value.slice(1, -1).replaceAll(value[0].repeat(2), value[0]);
        if (escapes)
          text = text.replace(
            /\\([\s\S])/g,
            (_, c: string) => escapeChars[c] ?? c,
          );
        return mysql ? text.replace(/ +$/, "") : text;
      }),
    ),
  ];
}

function scalar(
  type: DataType,
  db: Schema,
  name: string,
  options: Options,
  warn: Warn,
): JsonSchema {
  const mysql = options.dialect === "mysql";
  const policy = options.serialization;
  const size = Number(type.arguments[0]);
  // A custom PostgreSQL type may have the same spelling as a MySQL built-in.
  if (!type.builtIn && !["vector", "halfvec", "citext"].includes(name)) {
    warn(
      "UNMAPPED_TYPE",
      "No JSON serialization configured for " + type.name + ".",
    );
    return true;
  }
  const unsigned =
    name === "oid" ||
    name === "oid8" ||
    (mysql &&
      (name === "serial" ||
        type.modifiers.some((m) => /^(unsigned|zerofill)$/i.test(m))));
  const width = name === "serial" ? (mysql ? 64 : 32) : bits.get(name);
  if (width) {
    if (width === 8 && size === 1 && policy?.tinyint1 === "boolean")
      return { type: "boolean" };
    return integer(width, unsigned, options, warn);
  }
  switch (name) {
    case "boolean":
    case "bool":
      return mysql && policy?.tinyint1 !== "boolean"
        ? integer(8, false, options, warn)
        : { type: "boolean" };
    case "enum":
      return { enum: labels(type.arguments, options, db, type.start.offset) };
    case "set":
      return {
        type: "array",
        uniqueItems: true,
        items: { enum: labels(type.arguments, options, db, type.start.offset) },
      };
    case "json":
    case "jsonb":
      return true;
    case "dec":
    case "decimal":
    case "fixed":
    case "numeric":
      return decimal(type.arguments, unsigned, options, warn);
    case "float":
    case "float4":
    case "float8":
    case "double":
    case "double precision":
    case "real":
      return floating(type, name, unsigned, db, options);
    case "year":
      return {
        anyOf: [
          { const: 0 },
          { type: "integer", minimum: 1901, maximum: 2155 },
        ],
      };
    case "uuid":
      return { type: "string", format: "uuid" };
    case "vector":
    case "halfvec": {
      // MySQL VECTOR(n) is a capacity. pgvector enforces an exact dimension.
      const limit = mysql ? size || 2048 : size;
      if (type.arguments.length && (!Number.isSafeInteger(size) || size < 1)) {
        warn("UNMAPPED_TYPE", "Invalid vector dimension in " + type.name + ".");
        return true;
      }
      // pgvector parses text as float32 before rounding halfvec to float16.
      // The two overflow midpoints are measured at the JSON wire boundary.
      const half = 65520 - 2 ** -9;
      const single = 2 ** 128 - 2 ** 103;
      const bounds = mysql
        ? {}
        : name === "halfvec"
          ? { exclusiveMinimum: -half, exclusiveMaximum: half }
          : { minimum: -single, maximum: single };
      return {
        type: "array",
        items: { type: "number", ...bounds },
        minItems: mysql ? 1 : limit || 1,
        maxItems: limit || 16000,
      };
    }
    case "binary":
    case "varbinary":
    case "bytea":
    case "blob":
    case "tinyblob":
    case "mediumblob":
    case "longblob":
    case "long varbinary":
      return policy?.binary === "hex"
        ? { type: "string", pattern: "^(?:[0-9a-fA-F]{2})*$" }
        : {
            type: "string",
            contentEncoding: "base64",
            pattern:
              "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$",
          };
    case "bit":
    case "varbit":
    case "bit varying": {
      const varying = name !== "bit";
      const length = size || 1;
      return {
        type: "string",
        pattern: "^[01]*$",
        ...(!varying ? { minLength: length } : {}),
        ...(varying && !size ? {} : { maxLength: length }),
      };
    }
    case "char":
    case "character":
    case "nchar":
    case "varchar":
    case "character varying":
    case "char varying":
    case "nchar varying":
    case "varcharacter":
    case "nvarchar":
    case "bpchar":
      if (Number.isFinite(size)) return { type: "string", maxLength: size };
      if (["char", "character", "nchar"].includes(name))
        return { type: "string", maxLength: 1 };
      return { type: "string" };
    case "timestamp":
    case "timestamptz":
    case "datetime":
    case "date":
    case "time":
    case "timetz":
      if (policy?.dates === "string") return { type: "string" };
      if (name === "date") return { type: "string", format: "date" };
      if (
        name === "timestamptz" ||
        type.modifiers.some((m) => /^with\s+time\s+zone$/i.test(m)) ||
        name === "timetz"
      )
        return {
          type: "string",
          format: name.startsWith("timestamp") ? "date-time" : "time",
        };
      if (name === "time")
        return {
          type: "string",
          pattern: mysql
            ? "^-?[0-9]{2,3}:[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?$"
            : "^[0-9]{2}:[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?$",
        };
      return {
        type: "string",
        pattern:
          "^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?$",
      };
    default:
      // Network, range, geometric and other built-ins use their text form.
      return { type: "string" };
  }
}

export function nullable(schema: JsonSchema): JsonSchema {
  if (schema === true) return true;
  if (schema === false) return { type: "null" };
  if (
    typeof schema.type === "string" &&
    ![
      "$ref",
      "$dynamicRef",
      "allOf",
      "anyOf",
      "oneOf",
      "not",
      "enum",
      "const",
      "if",
    ].some((key) => Object.hasOwn(schema, key))
  )
    return schema.type === "null"
      ? schema
      : { ...schema, type: [schema.type, "null"] };
  return { anyOf: [schema, { type: "null" }] };
}

function qualifiedName(type: DataType, options: Options) {
  return tokenize(type.name, options)
    .filter((t) => t.kind !== "symbol")
    .map((t) =>
      t.kind === "identifier"
        ? t.text.slice(1, -1).replaceAll('""', '"')
        : t.text.toLowerCase(),
    );
}
function typeName(type: DataType, options: Options) {
  if (type.builtIn)
    return type.name
      .replaceAll('"', "")
      .replace(/^pg_catalog\./i, "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/^national /, "");
  return qualifiedName(type, options).join(".");
}

// A catalog default may be an expression outside the DDL parser's grammar.
// Its presence still makes a NOT NULL column optional on insert.
type DomainOption = Constraint | { kind: "Default"; expression: string };
interface Definition {
  // The same unqualified spelling can bind to two different domains when
  // search_path changes between a domain declaration and a table declaration.
  identity?: object;
  labels?: readonly string[];
  base?: DataType;
  constraints?: DomainOption[];
}

function definition(
  type: DataType,
  db: Schema,
  o: Options,
  table: string[],
  warn?: Warn,
): Definition {
  if (type.builtIn || o.dialect !== "postgresql") return {};
  const parts = qualifiedName(type, o);
  const name = parts.join(".");
  const schema = parts.at(-2);
  const local = parts.at(-1)!;
  const search = db.sessionChanges
    .filter(
      (s) => s.key === "search_path" && s.start.offset < type.start.offset,
    )
    .at(-1)?.schemas;
  // Discovery's visibility flags reflect the exporting session. An explicit
  // SET changes lookup order for subsequent unqualified SQL declarations.
  const path = schema ? [schema] : search?.length ? search : undefined;
  const plugins = o.plugins?.flatMap((p) =>
    p.types.map((t) => ({ ...t, schema: t.schema ?? p.schema })),
  );
  let spec;
  for (const ns of path ?? ["public"]) {
    const matches = ({ name }: { name: string[] }) =>
      name.at(-1) === local && (name.at(-2) ?? "public") === ns;
    const declared = db.domains.find(matches);
    if (declared)
      return {
        base: declared.dataType,
        constraints: declared.constraints,
        identity: declared,
      };
    const enumeration = db.types.find(matches);
    if (enumeration)
      return {
        labels: labels(enumeration.values, o, db, enumeration.start.offset),
      };
    const visible = (t: { name: string; schema?: string; visible?: boolean }) =>
      t.name === local &&
      (path ? (t.schema ?? "public") === ns : t.visible !== false);
    spec = o.catalogTypes?.find(visible) ?? plugins?.find(visible);
    if (spec) break;
  }
  if (!spec?.domain) return { labels: spec?.labels };
  // Parse catalog text with the core grammar. Catalog expressions are never executed.
  const domain = spec.domain;
  const constraints: DomainOption[] = [];
  const span = { start: type.start, end: type.end };
  if (domain.notNull) constraints.push({ kind: "NotNull", ...span });
  try {
    const cast = parseExpression("CAST(NULL AS " + domain.declaration + ")", o);
    if (cast.kind !== "Cast") throw new SyntaxError();
    // format_type resolved the base in the catalog session. Its synthetic
    // CAST offsets must never pick up a user's later SET search_path.
    const base = cast.dataType;
    base.start.offset = 0;
    if (domain.default != null)
      constraints.push({
        kind: "Default",
        expression: domain.default,
      });
    for (const check of domain.checks) {
      if (!check.validated && (o.mode ?? "select") === "select") {
        warn?.(
          "NOT_VALID_CHECK",
          "Existing rows may not satisfy domain CHECK " + check.name + ".",
        );
        continue;
      }
      try {
        constraints.push({
          kind: "Check",
          expression: check.expression,
          tree: parseExpression(check.expression, o),
          ...span,
        });
      } catch {
        warn?.(
          "UNREPRESENTABLE_CHECK",
          "Unable to parse catalog CHECK " + check.name + " for " + name + ".",
        );
      }
    }
    return { base, constraints, identity: domain };
  } catch {
    warn?.(
      "UNMAPPED_DOMAIN",
      "Unable to parse catalog domain " + name + " on " + table.join(".") + ".",
    );
    return { constraints };
  }
}

export function domainConstraints(
  type: DataType,
  db: Schema,
  options: Options,
  table: string[],
): DomainOption[] {
  const result: DomainOption[] = [];
  const seen = new Set<object>();
  while (!type.dimensions.length && !type.builtIn) {
    const {
      base,
      constraints = [],
      identity,
    } = definition(type, db, options, table);
    if (identity && seen.has(identity)) break;
    if (identity) seen.add(identity);
    result.push(
      ...constraints.filter(
        (c) => c.kind === "NotNull" || c.kind === "Default",
      ),
    );
    if (!base) break;
    type = base;
  }
  return result;
}

// pg_get_expr prints nested integer domain checks as ((VALUE)::integer < n).
// Unwrap only scalar integer casts of VALUE on an integer representation.
// Other casts can round, truncate, or otherwise change comparison semantics.
function integerDomainCheck(tree: Expression): Expression {
  if (tree.kind === "Group") return integerDomainCheck(tree.items[0]);
  if (tree.kind === "Binary")
    return {
      ...tree,
      left: integerDomainCheck(tree.left),
      right: integerDomainCheck(tree.right),
    };
  if (
    tree.kind === "Cast" &&
    !tree.dataType.dimensions.length &&
    /^(?:smallint|integer|bigint)$/i.test(tree.dataType.name)
  ) {
    const op = integerDomainCheck(tree.operand);
    if (op.kind === "Reference" && op.name[0] === "value") return op;
  }
  return tree;
}

export function mapType(
  type: DataType,
  db: Schema,
  options: Options,
  warn: Warn,
  table: string[],
): JsonSchema {
  const seen = new Set<object>();
  function map(t: DataType): JsonSchema {
    const name = typeName(t, options);
    const def = definition(t, db, options, table, warn);
    if ((def.identity && seen.has(def.identity)) || seen.size >= 64) {
      warn(
        "UNMAPPED_DOMAIN",
        "Cyclic or excessively deep domain " + name + ".",
      );
      return true;
    }
    if (def.identity) seen.add(def.identity);
    let result: JsonSchema;
    const mappings = options.typeMappings;
    const custom =
      mappings && [t.name, name].find((k) => Object.hasOwn(mappings, k));
    if (custom !== undefined) result = structuredClone(mappings![custom]);
    else if (def.labels)
      result = def.labels.length ? { enum: [...def.labels] } : false;
    else if (def.base) {
      const props = { value: map(def.base) };
      for (const c of def.constraints!)
        if (c.kind === "Check") {
          const check =
            typeof props.value === "object" && props.value.type === "integer"
              ? integerDomainCheck(c.tree)
              : c.tree;
          applyCheck(check, props, options, warn);
        }
      result = props.value;
    } else {
      const key = t.extension ? name.split(".").at(-1)! : name;
      result = scalar(t, db, key, options, warn);
    }
    if (t.dimensions.length) {
      // PostgreSQL checks array element domains, but ignores declared bounds.
      const required = domainConstraints(
        { ...t, dimensions: [] },
        db,
        options,
        table,
      ).some((c) => c.kind === "NotNull");
      if (!required) result = nullable(result);
      for (const _ of t.dimensions) result = { type: "array", items: result };
    }
    return result;
  }
  return map(type);
}
