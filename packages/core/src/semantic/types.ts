import { resolveDomain } from "./domains.js";
import { pgSettings, type PostgresPlugin } from "../dialects/settings.js";
import pg18 from "./operators-18.js";
import pg19 from "./operators-19.js";

type Operator = {
  left: string;
  right: string;
  result: string;
  immutable: boolean;
  extension: boolean;
};
function catalog(source: string) {
  const operators = new Map<string, Operator[]>(),
    casts = new Map<string, string>(),
    categories = new Map<string, string>(),
    preferred = new Set<string>();
  for (const line of source.split("\n")) {
    const [kind, name, a, b, c, d, scope] = line.split(";");
    if (kind === "type") {
      categories.set(name, a);
      if (b === "1") preferred.add(name);
    }
    if (kind === "cast") casts.set(name + "|" + a, b + c);
    if (kind === "op") {
      const rows = operators.get(name) ?? [];
      rows.push({
        left: a,
        right: b,
        result: c,
        immutable: d === "i",
        extension: scope !== "pg_catalog",
      });
      operators.set(name, rows);
    }
  }
  return { operators, casts, categories, preferred };
}
const catalogs = new Map<string, ReturnType<typeof catalog>>();
const aliases: Record<string, string> = {
  int: "integer",
  int4: "integer",
  int8: "bigint",
  int2: "smallint",
  varchar: "character varying",
  char: "character",
  bool: "boolean",
  float8: "double precision",
  float4: "real",
  decimal: "numeric",
  timestamp: "timestamp without time zone",
  timestamptz: "timestamp with time zone",
  time: "time without time zone",
  timetz: "time with time zone",
  serial: "integer",
  bigserial: "bigint",
  smallserial: "smallint",
  float: "double precision",
};
const mysqlAliases: Record<string, string> = {
  integer: "int",
  int4: "int",
  int8: "bigint",
  int2: "smallint",
  int1: "tinyint",
  int3: "mediumint",
  bool: "tinyint",
  boolean: "tinyint",
  numeric: "decimal",
  dec: "decimal",
  fixed: "decimal",
  real: "double",
  signed: "bigint",
  unsigned: "bigint",
  float4: "float",
  float8: "double",
};
export function normalize(name: string, pg: boolean): string {
  const base = name
    .toLowerCase()
    .replace(/\([^()]*\)/g, "")
    .replace(/\s+unsigned$/, "")
    .trim();
  if (base.endsWith("[]"))
    return normalize(base.replace(/(?:\[\])+$/, ""), pg) + "[]";
  const map = pg ? aliases : mysqlAliases;
  return Object.hasOwn(map, base) ? map[base] : base;
}
export type Conversion =
  | "exact"
  | "implicit"
  | "assignment"
  | "explicit"
  | "runtime"
  | "incompatible"
  | "unknown";
export type Issue = (code: string, message: string, warning?: boolean) => void;
const mysqlNumber =
  /^(tinyint|smallint|mediumint|int|bigint|decimal|float|double|bit|year)$/;
const mysqlString = /char|text|blob|binary|enum|set/;
export function rules(
  pg: boolean,
  version: string,
  extensions: string[],
  enumLabels: ReadonlyMap<string, readonly string[]>,
  plugins: readonly PostgresPlugin[] = [],
  discovered = false,
  types?: ReadonlyMap<string, import("../dialects/settings.js").ExtensionType>,
) {
  if (pg && !catalogs.has(version))
    catalogs.set(version, catalog(version === "18" ? pg18 : pg19));
  const data = catalogs.get(version);
  const extraOps = new Map<string, Operator[]>(),
    extraCasts = new Map<string, string>();
  if (pg && extensions.length) {
    const add = (op: string, row: Operator) =>
      extraOps.set(op, [...(extraOps.get(op) ?? []), row]);
    const settings = pgSettings(version);

    for (const [ext, op, left, right, result, vol] of settings.operators)
      if (extensions.includes(ext) && !discovered)
        add(op, {
          left,
          right,
          result,
          immutable: vol === "i",
          extension: false,
        });
    for (const [ext, from, to, context, vol] of settings.casts)
      if (extensions.includes(ext) && !discovered)
        extraCasts.set(from + "|" + to, context + vol);
    for (const plugin of plugins)
      if (extensions.includes(plugin.extension)) {
        for (const op of plugin.operators ?? [])
          if (op.visible !== false)
            add(op.operator, { ...op, extension: false });
        for (const c of plugin.casts ?? [])
          extraCasts.set(
            c.from + "|" + c.to,
            c.context[0] + (c.immutable ? "i" : "s"),
          );
      }
  }
  const castInfo = (from: string, to: string) =>
    extraCasts.get(from + "|" + to) ??
    (discovered &&
    [from, to].some(
      (name) => pgSettings(version).types.get(name)?.extension === "vector",
    )
      ? undefined
      : data?.casts.get(from + "|" + to));
  function conversion(from: string | undefined, to: string): Conversion {
    if (!from || from === "parameter") return "unknown";
    if (from === to) return "exact";
    if (from === "null" || from === "unknown") return "implicit";
    if (!pg) {
      if (mysqlNumber.test(from) && mysqlNumber.test(to)) return "implicit";
      if (mysqlString.test(from) && mysqlString.test(to)) return "implicit";
      if (mysqlString.test(to) && mysqlNumber.test(from)) return "implicit";
      return "runtime";
    }
    if (types) {
      const src = resolveDomain(from, types)?.base ?? from,
        dst = resolveDomain(to, types)?.base ?? to;
      if (src !== from || dst !== to)
        return src === dst ? "implicit" : conversion(src, dst);
    }
    if (from.endsWith("[]") && to.endsWith("[]"))
      return conversion(from.slice(0, -2), to.slice(0, -2));
    const context = castInfo(from, to)?.[0];
    if (context === "i") return "implicit";
    if (context === "a" || data!.categories.get(to) === "S")
      return "assignment";
    if (context === "e" || data!.categories.get(from) === "S")
      return "explicit";
    if (
      (!data!.categories.has(from) && !from.endsWith("[]")) ||
      (!data!.categories.has(to) && !to.endsWith("[]"))
    )
      return "unknown";
    return "incompatible";
  }
  function implicit(from: string, to: string) {
    return ["exact", "implicit"].includes(conversion(from, to));
  }
  function common(
    types: (string | undefined)[],
    issue: Issue,
  ): string | undefined {
    if (types.some((t) => !t || t === "parameter")) return;
    const known = types.filter(
      (t): t is string => !!t && t !== "null" && t !== "unknown",
    );
    if (!known.length) return pg ? "text" : "null";
    if (!pg) {
      if (known.every((t) => mysqlNumber.test(t)))
        return known.some((t) => ["float", "double"].includes(t))
          ? "double"
          : known.includes("decimal")
            ? "decimal"
            : "bigint";
      if (known.every((t) => t === known[0])) return known[0];
      return known.some((t) => t === "longtext") ? "longtext" : "varchar";
    }
    let result = known[0];
    for (const t of known.slice(1))
      if (!implicit(t, result) && implicit(result, t)) result = t;
    if (!known.every((t) => implicit(t, result))) {
      issue(
        "INCOMPATIBLE_BRANCH_TYPES",
        "No common type for " + known.join(", "),
      );
      return;
    }
    return result;
  }
  function rank(arg: string, p: string) {
    if (p === arg) return 100;
    if (types && resolveDomain(arg, types)?.base === p) return 99;
    if (arg === "unknown" || arg === "null")
      return p === "text"
        ? 10
        : data!.categories.get(p) === "S"
          ? 8
          : data!.preferred.has(p)
            ? 3
            : 1;
    if (p === '"any"' || p.startsWith("any")) {
      if (p === "anyenum" && !enumLabels.has(arg)) return -1;
      if (
        p.endsWith("range") &&
        (!arg.endsWith("range") ||
          p.endsWith("multirange") !== arg.endsWith("multirange"))
      )
        return -1;
      if (p.endsWith("nonarray") && arg.endsWith("[]")) return -1;
      if (p.endsWith("array") && !p.endsWith("nonarray") && !arg.endsWith("[]"))
        return -1;
      return 0;
    }
    if (!implicit(arg, p)) return -1;
    return data!.preferred.has(p) ? 6 : 4;
  }
  function operator(
    op: string,
    left: string | undefined,
    right: string | undefined,
    issue: Issue,
    restricted: boolean,
    convert?: (i: number, t: string) => void,
  ) {
    if (!left || !right || left === "parameter" || right === "parameter")
      return;
    if (!pg) {
      if (
        [
          "=",
          "<>",
          "!=",
          "<",
          ">",
          ">=",
          "<=",
          "AND",
          "OR",
          "XOR",
          "||",
          "<=>",
          "&&",
        ].includes(op)
      )
        return "int";
      if (op === "DIV") return "bigint";
      if (op === "->>") return "longtext";
      if (op === "->") return "json";
      if (["&", "|", "^", "<<", ">>", "~"].includes(op)) return "bigint";
      const operands = left === "-" ? [right] : [left, right];
      const result = operands.some(
        (t) =>
          t !== "null" &&
          (!mysqlNumber.test(t) || t === "double" || t === "float"),
      )
        ? "double"
        : op === "/" || operands.includes("decimal")
          ? "decimal"
          : "bigint";
      operands.forEach((_, i) => convert?.(i, result));
      return result;
    }
    if (["AND", "OR"].includes(op)) {
      if (![left, right].every((t) => implicit(t, "boolean")))
        issue("INVALID_CONDITION", "Boolean operands required");
      return "boolean";
    }
    const unknown = (t: string) => t === "unknown" || t === "null";
    if (
      (unknown(left) || left === "-") &&
      unknown(right) &&
      ["+", "-", "*", "/", "%"].includes(op)
    ) {
      issue("AMBIGUOUS_OPERATOR", "Both operands of " + op + " need a type");
      return;
    }
    if (op === "||" && (left.endsWith("[]") || right.endsWith("[]"))) {
      const element = common(
        [left, right].map((t) => t.replace(/\[\]$/, "")),
        issue,
      );
      if (!element) return;
      [left, right].forEach((t, i) =>
        convert?.(i, t.endsWith("[]") || unknown(t) ? element + "[]" : element),
      );
      return element + "[]";
    }
    const key = op === "!=" ? "<>" : op;
    const rows = [
      ...(data!.operators.get(key) ?? []),
      ...(extraOps.get(key) ?? []),
    ];
    let best = -1,
      selected: Operator[] = [];
    for (const row of rows) {
      if (row.extension && (!extensions.includes("vector") || discovered))
        continue;
      if ((left === "-") !== (row.left === "-")) continue;
      const a = rank(left, row.left),
        b = rank(right, row.right);
      if (a < 0 || b < 0) continue;
      const exactUnknown =
        ([left, right].includes("unknown") || [left, right].includes("null")) &&
        row.left === row.right &&
        [left, right].includes(row.left);
      const score = a + b + (exactUnknown ? 50 : 0);
      if (score > best) {
        best = score;
        selected = [row];
      } else if (score === best) selected.push(row);
    }
    if (!selected.length) {
      issue(
        "OPERATOR_TYPE_MISMATCH",
        "No operator for " + left + " " + op + " " + right,
      );
      return;
    }
    const inlineConcat =
      op === "||" &&
      [left, right].every((t) =>
        ["S", "N", "B"].includes(data!.categories.get(t) ?? ""),
      );
    if (restricted && !inlineConcat && selected.every((r) => !r.immutable))
      issue(
        "NON_IMMUTABLE_OPERATOR",
        op + " requires a non-immutable operator",
      );
    const results = new Set(selected.map((r) => r.result));
    if (results.size !== 1) {
      issue("AMBIGUOUS_OPERATOR", "Cannot determine the result of " + op, true);
      return;
    }
    const result = selected[0].result;
    if (selected.length === 1) {
      const row = selected[0];
      if (left !== "-" && !row.left.startsWith("any")) convert?.(0, row.left);
      if (!row.right.startsWith("any"))
        convert?.(left === "-" ? 0 : 1, row.right);
    }
    if (result === "anyrange" || result === "anymultirange") {
      if (!unknown(left) && !unknown(right) && left !== right) {
        issue(
          "OPERATOR_TYPE_MISMATCH",
          "Range operands must have the same type",
        );
        return;
      }
      return unknown(left) ? right : left;
    }
    return result;
  }
  function castImmutable(from: string, to: string, enumerated: boolean) {
    const cast = castInfo(from, to);
    if (cast) return cast[1] === "i";
    return !(
      data?.categories.get(to) === "S" &&
      (["D", "T"].includes(data.categories.get(from) ?? "") ||
        enumerated ||
        from.endsWith("[]"))
    );
  }
  return { conversion, common, operator, rank, castImmutable };
}
export function literalType(text: string, pg: boolean) {
  const typed = /^(date|time|timestamp|interval)\s*'/i.exec(text);
  if (typed) return normalize(typed[1], pg);
  if (/^null$/i.test(text)) return "null";
  if (/^(true|false|unknown)$/i.test(text)) return pg ? "boolean" : "int";
  if (/^\d+$/.test(text)) {
    const n = BigInt(text);
    return n <= 2147483647n
      ? pg
        ? "integer"
        : "int"
      : n <= 9223372036854775807n
        ? "bigint"
        : pg
          ? "numeric"
          : "decimal";
  }
  if (/^[0-9.]/.test(text))
    return pg ? "numeric" : /e/i.test(text) ? "double" : "decimal";
  if (text === "*") return;
  return pg ? "unknown" : "varchar";
}
export function mysqlCall(
  name: string,
  args: (string | undefined)[],
  sample: string | undefined,
  common: ReturnType<typeof rules>["common"],
  issue: Issue,
) {
  const x = args[0];
  if (
    name === "if" ||
    name === "ifnull" ||
    name === "coalesce" ||
    name === "greatest" ||
    name === "least"
  )
    return common(name === "if" ? args.slice(1) : args, issue);
  if (name === "json_unquote") return x === "json" ? "longtext" : x;
  if (name === "nullif") return x === "int" ? "bigint" : x;
  if (/^(abs|round|truncate|ceil|ceiling|floor|sum|avg)$/.test(name)) {
    if (!x) return;
    if (!mysqlNumber.test(x) || x === "float" || x === "double")
      return "double";
    return x === "decimal" || name === "sum" || name === "avg"
      ? "decimal"
      : "bigint";
  }
  if (["min", "max", "any_value", "default"].includes(name)) return x;
  if (
    [
      "lower",
      "upper",
      "lcase",
      "ucase",
      "trim",
      "ltrim",
      "rtrim",
      "reverse",
      "substring",
      "substr",
      "replace",
      "concat",
      "concat_ws",
    ].includes(name)
  ) {
    if (args.includes("longtext")) return "longtext";
    if (args.includes("text")) return "text";
    if (args.some((t) => t && /binary|blob/.test(t))) return "varbinary";
    return "varchar";
  }
  if (/^sha(1|2)?$|^md5$|^uuid$/.test(name)) return "varchar";
  if (
    [
      "now",
      "current_timestamp",
      "localtimestamp",
      "sysdate",
      "utc_timestamp",
    ].includes(name)
  )
    return "datetime";
  if (["curdate", "current_date", "utc_date"].includes(name)) return "date";
  if (name === "rand") return "double";
  if (name === "count") return "bigint";
  return sample;
}
