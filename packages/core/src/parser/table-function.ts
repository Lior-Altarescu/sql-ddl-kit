import type { Expression, SelectArm, DataType } from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
import { dataType } from "./data-type.js";
import { annotatePaths } from "../json-path.js";
import { sqlJson } from "./sql-json.js";
type Functions = Extract<SelectArm["from"], { functions: unknown }>;
type Entry = Functions["functions"][number];

export function tableFunction(
  s: Stream,
  dialect: Dialect,
  read: () => Expression,
  lateral: boolean,
  alias: () => { alias?: string },
): Functions | undefined {
  const { peek, need, is, eat, identifier, list, fail } = s;
  const pg = dialect.postgresExtensions;
  const rowsFrom = pg && is("ROWS") && peek(1)?.text.toUpperCase() === "FROM";
  const json = is("JSON_TABLE") && peek(1)?.text === "(";
  if (!rowsFrom && !json) {
    if (!pg) return;
    let i = 1;
    while (peek(i)?.text === ".") i += 2;
    if (peek(i)?.text !== "(") return;
  }
  function definitions() {
    need("(");
    const defs = list(() => ({
      name: identifier(),
      type: dataType(s, dialect),
    }));
    need(")");
    return defs;
  }
  function entry(): Entry {
    const call = json ? sqlJson(s, dialect, read) : read();
    if (call.kind !== "Call" || call.aggregate)
      return fail("Expected table function");
    if (json)
      annotatePaths(call, pg, dialect.modes.has("NO_BACKSLASH_ESCAPES"));
    return { call, definitions: rowsFrom && eat("AS") ? definitions() : [] };
  }
  let functions: Entry[];
  if (rowsFrom) {
    need("ROWS");
    need("FROM");
    need("(");
    functions = list(entry);
    need(")");
  } else functions = [entry()];
  const ordinality = pg && !json && eat("WITH");
  if (ordinality) need("ORDINALITY");
  const bareDefinitions = pg && !json && is("AS") && peek(1)?.text === "(";
  if (bareDefinitions) need("AS");
  const label = bareDefinitions ? {} : alias();
  if (!pg && (lateral || !label.alias))
    fail("MySQL JSON_TABLE requires an alias and disallows explicit LATERAL");
  let columns: string[] = [];
  if (pg && is("(")) {
    if (!label.alias && !bareDefinitions) fail("Expected function alias");
    if (bareDefinitions || ![",", ")"].includes(peek(2)?.text ?? "")) {
      if (json || ordinality || rowsFrom)
        fail("Unexpected record definition list");
      functions[0].definitions = definitions();
    } else columns = s.keys();
  }
  return { functions, rowsFrom, ordinality, lateral, columns, ...label };
}

export function functionSQL(
  t: Functions,
  expr: (e: Expression) => string,
  id: (name: string) => string,
  type: (d: DataType) => string,
  alias: string,
  columns: string,
) {
  const defs = (f: Entry) =>
    "(" +
    f.definitions.map((d) => id(d.name) + " " + type(d.type)).join(", ") +
    ")";
  const first = t.functions[0];
  const sql = t.rowsFrom
    ? "ROWS FROM (" +
      t.functions
        .map(
          (f) => expr(f.call) + (f.definitions.length ? " AS " + defs(f) : ""),
        )
        .join(", ") +
      ")"
    : expr(first.call);
  const names =
    !t.rowsFrom && first.definitions.length
      ? (alias || " AS") + " " + defs(first)
      : alias + columns;
  return (
    (t.lateral ? "LATERAL " : "") +
    sql +
    (t.ordinality ? " WITH ORDINALITY" : "") +
    names
  );
}
