import type {
  DataType,
  Expression,
  SQLJSONOptions,
  JSONBehavior,
} from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
import { dataType } from "./data-type.js";

type Call = Extract<Expression, { kind: "Call" }>;

// Preserve argument order and offsets for dependency traversal. PASSING and
// DEFAULT clauses refer to operands in args without duplicating their trees.
export function sqlJson(
  s: Stream,
  dialect: Dialect,
  read: () => Expression,
): Call {
  const { here, span, take, peek, eat, need, is, fail, identifier } = s;
  const start = here(),
    name = identifier(),
    fn = name.toLowerCase();
  const pg = dialect.postgresExtensions,
    table = fn === "json_table",
    query = fn === "json_query",
    exists = fn === "json_exists";
  const sqlJson: SQLJSONOptions = {};
  function format() {
    need("JSON");
    if (!eat("ENCODING")) return "JSON" as const;
    const encoding = (["UTF8", "UTF16", "UTF32"] as const).find(is);
    if (!encoding) return fail("Expected UTF8, UTF16 or UTF32");
    take();
    return encoding;
  }
  need("(");
  if (pg && !table && !query && !exists && fn !== "json_value") {
    const construction =
      fn === "json_object"
        ? "object"
        : fn === "json_array"
          ? "array"
          : fn === "json_scalar"
            ? "scalar"
            : fn === "json_serialize"
              ? "serialize"
              : "parse";
    sqlJson.construction = construction;
    const args: Expression[] = [];
    function value() {
      args.push(read());
      if (construction !== "scalar" && eat("FORMAT"))
        (sqlJson.formats ??= {})[args.length - 1] = format();
    }
    if (construction === "array" || construction === "object") {
      if (!is(")") && !is("RETURNING")) {
        do {
          if (construction === "object") {
            args.push(read());
            if (!is("VALUE") && !is(":") && args.length === 1) {
              // PostgreSQL also has the ordinary json_object(text[]) overloads.
              if (eat(",")) args.push(read());
              need(")");
              return { kind: "Call", name: [name], args, ...span(start) };
            }
            if (!eat(":")) need("VALUE");
          }
          value();
        } while (eat(","));
        if (is("ABSENT") || is("NULL")) {
          sqlJson.onNull = take().text.toUpperCase() as "ABSENT" | "NULL";
          need("ON");
          need("NULL");
        }
      }
    } else value();
    if (
      (construction === "object" || construction === "parse") &&
      (is("WITH") || is("WITHOUT"))
    ) {
      sqlJson.unique = take().text.toUpperCase() === "WITH";
      need("UNIQUE");
      eat("KEYS");
    }
    if (
      construction !== "parse" &&
      construction !== "scalar" &&
      eat("RETURNING")
    ) {
      sqlJson.returning = dataType(s, dialect, false);
      if (eat("FORMAT")) sqlJson.outputFormat = format();
    }
    need(")");
    return { kind: "Call", name: [name], args, sqlJson, ...span(start) };
  }
  const args = [read()];
  if (pg && eat("FORMAT")) sqlJson.format = format();
  need(",");
  const path = read();
  if (!pg && (path.kind !== "Literal" || !/^['"_]/.test(path.text)))
    fail("JSON_VALUE requires a literal path");
  if (
    table &&
    (path.kind !== "Literal" || !/^(?:['"_$]|[eE]')/.test(path.text))
  )
    fail("Expected literal JSON_TABLE path");
  args.push(path);
  const names = new Set<string>();
  function tableName() {
    const name = identifier();
    const key = pg ? name : name.toLowerCase();
    if (names.has(key)) fail("Duplicate JSON_TABLE column or path name");
    names.add(key);
    return name;
  }
  if (table && pg && eat("AS")) sqlJson.pathName = tableName();
  if (pg && eat("PASSING")) {
    sqlJson.passing = s.list(() => {
      args.push(read());
      const value = eat("FORMAT") ? { format: format() } : {};
      need("AS");
      return { name: identifier(), ...value };
    });
  }
  if (!table && !exists && eat("RETURNING")) {
    const mark = here();
    if (!pg && (is("SIGNED") || is("UNSIGNED"))) {
      take();
      eat("INTEGER");
      sqlJson.returning = {
        kind: "DataType",
        name: s.source(mark),
        arguments: [],
        dimensions: [],
        modifiers: [],
        builtIn: true,
        ...span(mark),
      };
    } else {
      if (
        !pg &&
        !/^(?:CHAR|BINARY|DATE|DATETIME|TIME|DECIMAL|FLOAT|DOUBLE|REAL|JSON|YEAR)$/i.test(
          peek()?.text ?? "",
        )
      )
        fail("Expected MySQL JSON_VALUE return type");
      sqlJson.returning = dataType(s, dialect, false);
    }
    if (query && eat("FORMAT")) sqlJson.outputFormat = format();
  }
  function wrapping(sqlJson: SQLJSONOptions) {
    if (is("WITH") || is("WITHOUT")) {
      sqlJson.wrapper = eat("WITH")
        ? eat("CONDITIONAL")
          ? "WITH CONDITIONAL"
          : (eat("UNCONDITIONAL"), "WITH")
        : (take(), "WITHOUT");
      eat("ARRAY");
      need("WRAPPER");
    }
    if (is("KEEP") || is("OMIT")) {
      if (is("OMIT") && sqlJson.wrapper && sqlJson.wrapper !== "WITHOUT")
        fail("Cannot specify OMIT QUOTES with a wrapper");
      sqlJson.quotes = take().text.toUpperCase() as "KEEP" | "OMIT";
      need("QUOTES");
      if (eat("ON")) {
        need("SCALAR");
        need("STRING");
      }
    }
  }
  function behavior(exists: boolean, query: boolean): JSONBehavior {
    if (eat("ERROR")) return "ERROR";
    if (exists) {
      const mode = (["TRUE", "FALSE", "UNKNOWN"] as const).find(is);
      if (!mode) return fail("Expected JSON_EXISTS error behavior");
      take();
      return mode;
    }
    if (eat("NULL")) return "NULL";
    if (query && eat("EMPTY")) {
      if (eat("OBJECT")) return "EMPTY OBJECT";
      eat("ARRAY");
      return "EMPTY ARRAY";
    }
    need("DEFAULT");
    const value = read();
    if (
      table &&
      !pg &&
      (value.kind !== "Literal" || !/^['"_]/.test(value.text))
    )
      fail("MySQL JSON_TABLE requires a string default");
    if (
      !pg &&
      value.kind !== "Literal" &&
      !(
        value.kind === "Unary" &&
        ["+", "-"].includes(value.operator) &&
        value.operand.kind === "Literal"
      )
    )
      fail("MySQL JSON defaults require a literal");
    return { defaultArgument: args.push(value) - 1 };
  }
  function actions(options: SQLJSONOptions, exists: boolean, query: boolean) {
    while (!is(")") && !is(",")) {
      const action = behavior(exists, query);
      need("ON");
      if (!exists && eat("EMPTY")) {
        if (options.onEmpty || (options.onError && (!table || pg)))
          fail("Unexpected ON EMPTY");
        options.onEmpty = action;
      } else {
        need("ERROR");
        if (options.onError) fail("Duplicate ON ERROR");
        options.onError = action;
      }
    }
  }
  type Columns = NonNullable<SQLJSONOptions["tableColumns"]>;
  function literal() {
    if (peek()?.kind !== "string") fail("Expected JSON path literal");
    return take().text;
  }
  function columns(depth: number): Columns {
    if (depth > 150) fail("JSON_TABLE nesting limit exceeded");
    need("COLUMNS");
    need("(");
    let ordinal = false;
    const result = s.list((): Columns[number] => {
      if (
        is("NESTED") &&
        (peek(1)?.kind === "string" || peek(1)?.text.toUpperCase() === "PATH")
      ) {
        take();
        eat("PATH");
        const path = literal(),
          pathName = pg && eat("AS") ? tableName() : undefined;
        return { nested: columns(depth + 1), path, pathName };
      }
      const name = tableName();
      if (eat("FOR")) {
        need("ORDINALITY");
        if (ordinal && pg) fail("Duplicate FOR ORDINALITY");
        ordinal = true;
        return { name, ordinality: true };
      }
      const type = dataType(s, dialect, !pg);
      const exists = eat("EXISTS");
      const options: SQLJSONOptions = {};
      if (pg && !exists && eat("FORMAT")) options.format = format();
      let path: string | undefined;
      if (!pg || is("PATH")) {
        need("PATH");
        path = literal();
      }
      if (pg && !exists) wrapping(options);
      actions(options, exists && pg, pg && !exists);
      return { name, type, exists, path, options };
    });
    need(")");
    return result;
  }
  if (table) {
    sqlJson.tableColumns = columns(1);
    if (pg && !is(")")) {
      sqlJson.onError = eat("ERROR")
        ? "ERROR"
        : (need("EMPTY"), eat("ARRAY"), "EMPTY ARRAY");
      need("ON");
      need("ERROR");
    }
  } else {
    if (query) wrapping(sqlJson);
    actions(sqlJson, exists, query);
  }
  need(")");
  return { kind: "Call", name: [name], args, sqlJson, ...span(start) };
}

export function jsonSQL(
  call: Call,
  expr: (e: Expression) => string,
  type: (dt: DataType) => string,
  id: (s: string) => string,
) {
  const j = call.sqlJson!,
    args = call.args.map(expr);
  function format(f: SQLJSONOptions["format"]) {
    return f ? " FORMAT JSON" + (f === "JSON" ? "" : " ENCODING " + f) : "";
  }
  if (j.construction) {
    const values: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const key = j.construction === "object" ? args[i++] + " VALUE " : "";
      values.push(key + args[i] + format(j.formats?.[i]));
    }
    const parts = [values.join(", ")];
    if (j.onNull) parts.push(j.onNull + " ON NULL");
    if (j.unique !== undefined)
      parts.push((j.unique ? "WITH" : "WITHOUT") + " UNIQUE KEYS");
    if (j.returning)
      parts.push("RETURNING " + type(j.returning) + format(j.outputFormat));
    return (
      call.name[0].toUpperCase() + "(" + parts.filter(Boolean).join(" ") + ")"
    );
  }
  let sql =
    call.name[0].toUpperCase() +
    "(" +
    args[0] +
    format(j.format) +
    ", " +
    args[1];
  if (j.pathName) sql += " AS " + id(j.pathName);
  if (j.passing)
    sql +=
      " PASSING " +
      j.passing
        .map((v, i) => args[i + 2] + format(v.format) + " AS " + id(v.name))
        .join(", ");
  if (j.returning)
    sql += " RETURNING " + type(j.returning) + format(j.outputFormat);
  function behaviors(j: SQLJSONOptions) {
    let sql = "";
    if (j.wrapper) sql += " " + j.wrapper + " ARRAY WRAPPER";
    if (j.quotes) sql += " " + j.quotes + " QUOTES";
    for (const key of ["onEmpty", "onError"] as const) {
      const mode = j[key];
      if (mode)
        sql +=
          " " +
          (typeof mode === "string"
            ? mode
            : "DEFAULT " + args[mode.defaultArgument]) +
          (key === "onEmpty" ? " ON EMPTY" : " ON ERROR");
    }
    return sql;
  }
  function columns(cols: NonNullable<SQLJSONOptions["tableColumns"]>): string {
    return (
      " COLUMNS (" +
      cols
        .map((c) => {
          if ("nested" in c)
            return (
              "NESTED PATH " +
              c.path +
              (c.pathName ? " AS " + id(c.pathName) : "") +
              columns(c.nested)
            );
          if ("ordinality" in c) return id(c.name) + " FOR ORDINALITY";
          return (
            id(c.name) +
            " " +
            type(c.type) +
            format(c.options.format) +
            (c.exists ? " EXISTS" : "") +
            (c.path ? " PATH " + c.path : "") +
            behaviors(c.options)
          );
        })
        .join(", ") +
      ")"
    );
  }
  if (j.tableColumns) {
    sql += columns(j.tableColumns);
    if (j.onError)
      sql += j.onError === "ERROR" ? " ERROR ON ERROR" : " EMPTY ON ERROR";
  } else sql += behaviors(j);
  return sql + ")";
}
