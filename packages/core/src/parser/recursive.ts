import type { Expression, Subquery } from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";
type CTE = Subquery["ctes"][number];

// PostgreSQL gram.y opt_search_clause / opt_cycle_clause and parse_cte.c.
// Check output names only when known. Stars may expand to multiple columns.
export function readTraversal(
  s: Stream,
  c: CTE,
  recursive: boolean,
  read: () => Expression,
) {
  const { eat, need, fail, identifier, list, is } = s;
  const ops = c.query.setOperations;
  if (!recursive || ops.length !== 1 || ops[0].operator !== "UNION")
    fail("SEARCH and CYCLE require a recursive UNION");
  let rhs = ops[0].select;
  while (rhs.grouped) rhs = rhs.grouped.select;
  if (
    !rhs.from ||
    ("name" in rhs.from &&
      !rhs.joins.length &&
      (rhs.from.name.length !== 1 || rhs.from.name[0] !== c.name))
  )
    fail("Recursive term must reference " + c.name);
  const output = new Set<string | undefined>(
    c.query.select.items.map(
      ({ alias, expression }, i) =>
        c.columns[i] ??
        alias ??
        (expression.kind === "Reference" ? expression.name.at(-1) : undefined),
    ),
  );
  const generated = new Set<string>();
  function generatedName() {
    const name = identifier();
    if (generated.has(name) || output.has(name))
      fail("Duplicate CTE output column " + name);
    generated.add(name);
    return name;
  }
  function keys() {
    const names = list(identifier);
    if (new Set(names).size !== names.length)
      fail("Duplicate traversal column");
    if (!output.has(undefined) && names.some((n) => !output.has(n)))
      fail("Unknown traversal column");
    need("SET");
    return names;
  }
  function constant() {
    if (is("(")) fail("Expected cycle constant");
    const value = read();
    if (value.kind !== "Literal") fail("Expected cycle constant");
    return value;
  }
  if (eat("SEARCH")) {
    const order = eat("BREADTH") ? "BREADTH" : "DEPTH";
    if (order === "DEPTH") need("DEPTH");
    need("FIRST");
    need("BY");
    c.search = { order, columns: keys(), sequence: generatedName() };
  }
  if (eat("CYCLE")) {
    const columns = keys();
    const mark = generatedName();
    let values;
    if (eat("TO")) {
      const to = constant();
      need("DEFAULT");
      values = { to, default: constant() };
    }
    need("USING");
    c.cycle = { columns, mark, values, path: generatedName() };
  }
}

export function traversalSQL(
  { search, cycle }: CTE,
  expr: (e: Expression) => string,
  id: (n: string) => string,
) {
  let text = "";
  if (search)
    text +=
      " SEARCH " +
      search.order +
      " FIRST BY " +
      search.columns.map(id).join(", ") +
      " SET " +
      id(search.sequence);
  if (cycle) {
    text +=
      " CYCLE " + cycle.columns.map(id).join(", ") + " SET " + id(cycle.mark);
    if (cycle.values)
      text +=
        " TO " +
        expr(cycle.values.to) +
        " DEFAULT " +
        expr(cycle.values.default);
    text += " USING " + id(cycle.path);
  }
  return text;
}
