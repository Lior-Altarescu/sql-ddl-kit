import type { Expression, SelectArm } from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";

type Table = Extract<SelectArm["from"], { name: string[] }>;

export function namedTable(
  s: Stream,
  pg: boolean,
  read: () => Expression,
  alias: () => { alias?: string },
): Table {
  const { eat, is, qualified, keys, need, take, list, identifier, fail } = s;
  const only = pg && eat("ONLY");
  const parens = only && eat("(");
  const t: Table = { name: qualified() };
  if (parens) need(")");
  if (only) t.only = true;
  else if (pg) eat("*");
  else if (eat("PARTITION")) t.partitions = keys();
  Object.assign(t, alias());
  while (!pg && (is("USE") || is("IGNORE") || is("FORCE"))) {
    const hint: NonNullable<Table["hints"]>[number] = {
      action: take().text.toUpperCase() as "USE" | "IGNORE" | "FORCE",
      indexes: [],
    };
    if (!eat("INDEX")) need("KEY");
    if (eat("FOR")) {
      if (eat("JOIN")) hint.scope = "JOIN";
      else {
        if (eat("ORDER")) hint.scope = "ORDER BY";
        else {
          need("GROUP");
          hint.scope = "GROUP BY";
        }
        need("BY");
      }
    }
    need("(");
    if (hint.action !== "USE" || !is(")")) hint.indexes = list(identifier);
    need(")");
    (t.hints ??= []).push(hint);
  }
  if (eat("TABLESAMPLE")) {
    const method = qualified();
    need("(");
    const args = list(read);
    need(")");
    if (
      !pg &&
      (method.length !== 1 ||
        !/^(system|bernoulli)$/i.test(method[0]) ||
        args.length !== 1 ||
        !["Parameter", "Literal"].includes(args[0].kind))
    )
      fail("Invalid MySQL sampling clause");
    t.sample = { method, args };
    if (pg && eat("REPEATABLE")) {
      need("(");
      t.sample.repeatable = read();
      need(")");
    }
  }
  return t;
}
export function namedSQL(
  t: Table,
  pg: boolean,
  expr: (e: Expression) => string,
  id: (s: string) => string,
  alias: string,
) {
  const names = (xs: string[]) => " (" + xs.map(id).join(", ") + ")";
  let sql = (t.only ? "ONLY " : "") + t.name.map(id).join(".");
  if (t.partitions) sql += " PARTITION" + names(t.partitions);
  sql += alias;
  for (const h of t.hints ?? [])
    sql +=
      " " +
      h.action +
      " INDEX" +
      (h.scope ? " FOR " + h.scope : "") +
      names(h.indexes);
  if (t.sample) {
    const { method, args, repeatable } = t.sample;
    sql +=
      " TABLESAMPLE " +
      (pg ? method.map(id).join(".") : method[0].toUpperCase()) +
      "(" +
      args.map(expr).join(", ") +
      ")";
    if (repeatable) sql += " REPEATABLE (" + expr(repeatable) + ")";
  }
  return sql;
}
