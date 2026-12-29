import type {
  SQLJSONOptions,
  JsonSegment,
  JsonPath,
  DynamicJsonPath,
} from "sql-ddl-kit-types";
export type { JsonSegment, JsonPath, DynamicJsonPath } from "sql-ddl-kit-types";
import { quotedEnd, readPath } from "./path-expression.js";
import { validateLimits, type Target } from "./dialects/index.js";
import type { Expression } from "./parser/expression.js";

const property = (name: string): JsonSegment => ({ kind: "Property", name });
function path(raw: string, parts: JsonSegment[]): JsonPath {
  return { kind: "JsonPath", raw, segments: [{ kind: "Root" }, ...parts] };
}
export function parseJsonPath(raw: string, target: Target): JsonPath {
  validateLimits(target);
  checkPathLength(raw.length, target);
  return readPath(
    raw,
    target.dialect === "postgresql",
    target.maxTokens ?? 524_288,
  );
}
function checkPathLength(length: number, target: Target) {
  if (length > (target.maxInputLength ?? 1_048_576))
    throw new SyntaxError("JSON path input length limit exceeded");
}
function unwrap(e: Expression): Expression {
  while (e.kind === "Cast" || e.kind === "Group")
    e = e.kind === "Cast" ? e.operand : e.items[0];
  return e;
}
function literal(expr: Expression, pg: boolean, noEscapes = false) {
  const e = unwrap(expr);
  if (e.kind !== "Literal") return;
  return stringLiteral(e.text, pg, noEscapes);
}
function stringLiteral(input: string, pg: boolean, noEscapes: boolean) {
  const text = input.replace(/^_\w+\s*/, "");
  if (pg && text.startsWith("$")) {
    const tag = text.slice(0, text.indexOf("$", 1) + 1);
    if (tag) return text.slice(tag.length, -tag.length);
  }
  if (text.startsWith("'") || (!pg && text.startsWith('"'))) {
    const q = text[0],
      value = text.slice(1, -1).replaceAll(q + q, q);
    return pg || noEscapes
      ? value
      : value.replace(
          /\\(.)/gs,
          (_, c: string) =>
            ({ n: "\n", r: "\r", t: "\t", b: "\b", "0": "\0" })[c] ?? c,
        );
  }
}
function arrayKeys(raw: string, limit = 524_288) {
  raw = raw.trim();
  if (/^\{\s*\}$/.test(raw)) return [];
  if (!raw.startsWith("{") || !raw.endsWith("}")) return;
  const keys: string[] = [];
  let i = 1;
  while (i < raw.length) {
    while (/\s/.test(raw[i])) i++;
    let field: string;
    if (raw[i] === '"') {
      const end = quotedEnd(raw, i);
      if (end < 0) return;
      field = raw.slice(i + 1, end - 1);
      i = end;
      while (/\s/.test(raw[i])) i++;
    } else {
      const start = i;
      while (i < raw.length && !/[,"{}]/.test(raw[i])) {
        if (raw[i] === "\\") i++;
        i++;
      }
      field = raw.slice(start, i).trimEnd();
      if (!field || field.toUpperCase() === "NULL") return;
    }
    if (keys.length === limit)
      throw new SyntaxError("JSON path token limit exceeded");
    keys.push(field.replace(/\\(.)/gs, "$1"));
    if (raw[i] === "}") return i === raw.length - 1 ? keys : undefined;
    if (raw[i++] !== ",") return;
  }
}
function pgKeys(keys: string[], raw: string) {
  return path(
    raw,
    keys.map((value) =>
      /^-?\d+$/.test(value) ? { kind: "KeyOrIndex", value } : property(value),
    ),
  );
}
function pgArray(expr: Expression) {
  const a = unwrap(expr);
  if (a.kind === "Array") {
    const values = a.items.map((i) => literal(i, true));
    if (values.every((v): v is string => v !== undefined))
      return pgKeys(values, JSON.stringify(values));
  } else {
    const raw = literal(a, true);
    if (raw !== undefined) {
      const keys = arrayKeys(raw);
      if (keys) return pgKeys(keys, raw);
    }
  }
}
function pgKey(expr: Expression) {
  const key = literal(expr, true);
  if (key !== undefined) return path(key, [property(key)]);
  const e = unwrap(expr);
  const value =
    e.kind === "Unary" && e.operator === "-" && e.operand.kind === "Literal"
      ? "-" + e.operand.text
      : e.kind === "Literal"
        ? e.text
        : "";
  if (/^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)))
    return path(value, [{ kind: "ArrayIndex", index: Number(value) }]);
}

export function resolveJsonPath(
  spec: DynamicJsonPath,
  value: string | number | string[],
  target: Target,
): JsonPath {
  if (spec.format === "path" && typeof value === "string")
    return parseJsonPath(value, target);
  validateLimits(target);
  const limit = target.maxTokens ?? 524_288;
  if ((Array.isArray(value) ? value.length : 1) > limit)
    throw new SyntaxError("JSON path token limit exceeded");
  if (Array.isArray(value)) {
    let length = 0;
    for (const key of value) {
      if (typeof key !== "string")
        throw new TypeError("Invalid runtime JSON path value");
      length += key.length;
      checkPathLength(length, target);
    }
  } else checkPathLength(String(value).length, target);
  if (spec.format === "key") {
    if (typeof value === "string") return path(value, [property(value)]);
    if (typeof value === "number" && Number.isSafeInteger(value))
      return path(String(value), [{ kind: "ArrayIndex", index: value }]);
  }
  if (spec.format === "keys") {
    const keys = typeof value === "string" ? arrayKeys(value, limit) : value;
    if (Array.isArray(keys))
      return pgKeys(
        keys,
        typeof value === "string" ? value : JSON.stringify(keys),
      );
  }
  throw new TypeError("Invalid runtime JSON path value");
}
// SQL parsing must also accept runtime parameters and paths outside this subset.
export function annotatePaths(e: Expression, pg: boolean, noEscapes = false) {
  const add = (p?: JsonPath) => {
    if (p) (e.jsonPaths ??= []).push(p);
  };
  function dynamic(
    argument: number,
    format: DynamicJsonPath["format"],
    count = 1,
  ) {
    (e.dynamicPaths ??= []).push({
      kind: "DynamicJsonPath",
      format,
      argument,
      ...(count > 1 ? { count } : {}),
    });
  }
  function pgArgument(arg: Expression, format: "key" | "keys") {
    const parsed = format === "key" ? pgKey(arg) : pgArray(arg);
    if (parsed) add(parsed);
    else if (unwrap(arg).kind !== "Literal") dynamic(1, format);
  }
  function sqlPath(arg?: Expression, argument = 1) {
    if (!arg) return;
    const raw = literal(arg, pg, noEscapes);
    if (raw === undefined) {
      if (unwrap(arg).kind !== "Literal") dynamic(argument, "path");
      return;
    }
    addRaw(raw);
  }
  function addRaw(raw: string) {
    try {
      add(parseJsonPath(raw, { dialect: pg ? "postgresql" : "mysql" }));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  // Each NESTED PATH establishes a new context. Preserve relative paths
  // in declaration order without concatenating roots across contexts.
  function tablePaths(columns: NonNullable<SQLJSONOptions["tableColumns"]>) {
    for (const c of columns) {
      if ("ordinality" in c) continue;
      if ("name" in c && c.path === undefined) {
        add(path("$." + JSON.stringify(c.name), [property(c.name)]));
        continue;
      }
      const raw = stringLiteral(c.path!, pg, noEscapes);
      if (raw !== undefined) addRaw(raw);
      if ("nested" in c) tablePaths(c.nested);
    }
  }
  if (e.kind === "Binary") {
    if (["->", "->>"].includes(e.operator))
      pg ? pgArgument(e.right, "key") : sqlPath(e.right);
    else if (pg && ["#>", "#>>", "#-"].includes(e.operator))
      pgArgument(e.right, "keys");
    else if (pg && ["@?", "@@"].includes(e.operator)) sqlPath(e.right);
  } else if (
    e.kind === "Subscript" &&
    (literal(e.index, true) !== undefined ||
      e.operand.jsonPaths ||
      e.operand.dynamicPaths)
  )
    pgArgument(e.index, "key");
  else if (e.kind === "Call") {
    const fn = e.name.at(-1)!.toLowerCase(),
      args = e.args;
    if (e.sqlJson?.tableColumns) {
      sqlPath(args[1]);
      tablePaths(e.sqlJson.tableColumns);
    } else if (pg) {
      if (e.sqlJson && !e.sqlJson.construction) sqlPath(args[1]);
      else if (/^jsonb?_extract_path(_text)?$/.test(fn)) {
        const keys = args.slice(1).map((a) => literal(a, true));
        if (keys.length && keys.every((v): v is string => v !== undefined))
          add(pgKeys(keys, JSON.stringify(keys)));
        else if (keys.length) dynamic(1, "keys", keys.length);
      } else if (
        /^jsonb_path_(query(_array|_first)?|exists|match)(_tz)?$/.test(fn)
      )
        sqlPath(args[1]);
      else if (
        ["jsonb_set", "jsonb_set_lax", "jsonb_insert"].includes(fn) &&
        args[1]
      )
        pgArgument(args[1], "keys");
    } else if (
      ["json_extract", "json_remove", "json_contains_path"].includes(fn)
    ) {
      const start = fn === "json_contains_path" ? 2 : 1;
      for (let i = start; i < args.length; i++) sqlPath(args[i], i);
    } else if (
      [
        "json_set",
        "json_replace",
        "json_insert",
        "json_array_append",
        "json_array_insert",
      ].includes(fn)
    ) {
      for (let i = 1; i < args.length; i += 2) sqlPath(args[i], i);
    } else if (fn === "json_contains") sqlPath(args[2], 2);
    else if (["json_value", "json_length", "json_keys"].includes(fn))
      sqlPath(args[1]);
  }
}
