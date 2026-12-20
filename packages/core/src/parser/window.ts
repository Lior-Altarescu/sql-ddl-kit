import type {
  AggregateClauses,
  Expression,
  WindowSort,
  WindowBound,
  WindowFrame,
} from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";

export function windowSyntax(s: Stream, pg: boolean, read: () => Expression) {
  const { need, eat, is, fail, list, identifier } = s;
  function choice<T extends string>(...choices: T[]): T | undefined {
    return choices.find(eat);
  }
  function sort(): WindowSort[] {
    need("ORDER");
    need("BY");
    return list(() => {
      const item: WindowSort = { expression: read() };
      const dir = choice("ASC", "DESC");
      if (dir) item.direction = dir;
      if (pg && eat("NULLS"))
        item.nulls = choice("FIRST", "LAST") ?? fail("Expected FIRST or LAST");
      return item;
    });
  }
  function bound(): WindowBound {
    if (eat("CURRENT")) {
      need("ROW");
      return { direction: "CURRENT ROW" };
    }
    const offset = eat("UNBOUNDED") ? "UNBOUNDED" : read();
    const direction =
      choice("PRECEDING", "FOLLOWING") ?? fail("Expected frame direction");
    return { offset, direction };
  }
  function frame(unit: WindowFrame["unit"]) {
    const between = eat("BETWEEN");
    const f: WindowFrame = { unit, start: bound() };
    if (between) {
      need("AND");
      f.end = bound();
    }
    const a = f.start,
      b = f.end;
    if (
      (a.direction === "FOLLOWING" &&
        (a.offset === "UNBOUNDED" || b?.direction !== "FOLLOWING")) ||
      (b?.direction === "PRECEDING" &&
        (b.offset === "UNBOUNDED" || a.direction === "CURRENT ROW"))
    )
      fail("Invalid frame bounds");
    if (pg && eat("EXCLUDE")) {
      if (eat("CURRENT")) {
        need("ROW");
        f.exclude = "CURRENT ROW";
      } else if (eat("NO")) {
        need("OTHERS");
        f.exclude = "NO OTHERS";
      } else
        f.exclude = choice("GROUP", "TIES") ?? fail("Expected frame exclusion");
    }
    return f;
  }

  function spec() {
    const w: Exclude<AggregateClauses["over"], string | undefined> = {};
    if (![")", "PARTITION", "ORDER", "ROWS", "RANGE", "GROUPS"].some(is))
      w.base = identifier();
    if (eat("PARTITION")) {
      need("BY");
      w.partitionBy = list(read);
    }
    if (is("ORDER")) w.orderBy = sort();
    const unit = pg
      ? choice("ROWS", "RANGE", "GROUPS")
      : choice("ROWS", "RANGE");
    if (unit) w.frame = frame(unit);
    need(")");

    return w;
  }
  return { choice, sort, spec };
}
// PostgreSQL gram.y func_expr/frame_extent and MySQL sql_yacc.yy sum_expr/window_spec.
export function callClauses(
  s: Stream,
  d: Dialect,
  read: () => Expression,
  fn: string,
  quantifier: AggregateClauses["quantifier"],
  arity: number,
) {
  const pg = d.postgresExtensions,
    { need, eat, is, fail, list, peek, take, identifier } = s;
  const c: AggregateClauses = {};
  if (quantifier) {
    if (!arity) fail("Expected aggregate argument");
    c.quantifier = quantifier;
  }
  const { choice, sort, spec } = windowSyntax(s, pg, read);
  if ((pg || fn === "GROUP_CONCAT") && is("ORDER")) c.orderBy = sort();
  if (!pg && fn === "GROUP_CONCAT" && eat("SEPARATOR")) {
    if (peek()?.kind !== "string") fail("Expected separator string");
    c.separator = take().text;
  }
  need(")");
  if (pg && is("WITHIN") && peek(1)?.text.toUpperCase() === "GROUP") {
    if (c.orderBy || quantifier === "DISTINCT")
      fail("Conflicting ordered aggregate clauses");
    take();
    take();
    need("(");
    c.withinGroup = sort();
    need(")");
  }
  if (pg && is("FILTER") && peek(1)?.text === "(") {
    take();
    take();
    need("WHERE");
    c.filter = read();
    need(")");
  }
  if (
    !pg &&
    fn === "NTH_VALUE" &&
    is("FROM") &&
    peek(1)?.text.toUpperCase() === "FIRST"
  ) {
    take();
    take();
    c.fromFirst = true;
  }
  if ((!pg || d.version === "19") && peek(1)?.text.toUpperCase() === "NULLS") {
    const treatment = pg ? choice("IGNORE", "RESPECT") : choice("RESPECT");
    if (treatment) {
      take();
      c.nulls = treatment;
    }
  }
  if (eat("OVER")) {
    if (!eat("(")) c.over = identifier();
    else {
      c.over = spec();
    }
  } else if (c.nulls || c.fromFirst) fail("Expected OVER");
  return Object.keys(c).length ? c : undefined;
}
export function clauseChildren(c: AggregateClauses): Expression[] {
  const out: Expression[] = [];
  function order(items?: WindowSort[]) {
    items?.forEach((i) => out.push(i.expression));
  }
  order(c.withinGroup);
  order(c.orderBy);
  if (c.filter) out.push(c.filter);
  const w = c.over;
  if (typeof w === "object") {
    if (w.partitionBy) out.push(...w.partitionBy);
    order(w.orderBy);
    for (const b of [w.frame?.start, w.frame?.end])
      if (b && b.direction !== "CURRENT ROW" && b.offset !== "UNBOUNDED")
        out.push(b.offset);
  }
  return out;
}
function windowWriter(
  expr: (e: Expression) => string,
  id: (name: string) => string,
) {
  const words = (...items: (string | undefined)[]) =>
    items.filter(Boolean).join(" ");
  function order(items?: WindowSort[]) {
    return (
      items &&
      "ORDER BY " +
        items
          .map((i) =>
            words(
              expr(i.expression),
              i.direction,
              i.nulls && "NULLS " + i.nulls,
            ),
          )
          .join(", ")
    );
  }
  function bound(b: WindowBound) {
    return b.direction === "CURRENT ROW"
      ? b.direction
      : words(
          b.offset === "UNBOUNDED" ? b.offset : expr(b.offset),
          b.direction,
        );
  }
  function frame(f: WindowFrame) {
    return words(
      f.unit,
      f.end
        ? "BETWEEN " + bound(f.start) + " AND " + bound(f.end)
        : bound(f.start),
      f.exclude && "EXCLUDE " + f.exclude,
    );
  }

  function spec(w: AggregateClauses["over"]) {
    return typeof w === "object"
      ? "(" +
          words(
            w.base && id(w.base),
            w.partitionBy &&
              "PARTITION BY " + w.partitionBy.map(expr).join(", "),
            order(w.orderBy),
            w.frame && frame(w.frame),
          ) +
          ")"
      : w && id(w);
  }
  return { words, order, spec };
}
export function windowSQL(
  w: Exclude<AggregateClauses["over"], string | undefined>,
  expr: (e: Expression) => string,
  id: (name: string) => string,
) {
  return windowWriter(expr, id).spec(w);
}
export function callSQL(
  args: Expression[],
  c: AggregateClauses,
  expr: (e: Expression) => string,
  id: (name: string) => string,
) {
  const { words, order, spec: render } = windowWriter(expr, id);
  const spec = render(c.over);
  return words(
    "(" +
      words(
        c.quantifier,
        args.map(expr).join(", "),
        order(c.orderBy),
        c.separator && "SEPARATOR " + c.separator,
      ) +
      ")",
    c.withinGroup && "WITHIN GROUP (" + order(c.withinGroup) + ")",
    c.filter && "FILTER (WHERE " + expr(c.filter) + ")",
    c.fromFirst ? "FROM FIRST" : undefined,
    c.nulls && c.nulls + " NULLS",
    spec && "OVER " + spec,
  );
}

export function positionalWindow(
  w: Exclude<AggregateClauses["over"], string | undefined>,
) {
  const numeric = (e: Expression) =>
    e.kind === "Literal" && /^\d+$/.test(e.text);
  return (
    w.partitionBy?.some(numeric) ||
    w.orderBy?.some((key) => numeric(key.expression))
  );
}
// Verifying a named window needs the containing SELECT's WINDOW definitions.
export function windowIssue(
  c: AggregateClauses,
  pg: boolean,
  name: string,
  arity: number,
) {
  const w = c.over;
  if (!w) return;
  const navigation = ["lag", "lead", "nth_value", "first_value", "last_value"];
  if (c.nulls && !navigation.includes(name))
    return "does not accept a null treatment";
  if (!pg) {
    if (
      [
        "row_number",
        "rank",
        "dense_rank",
        "percent_rank",
        "cume_dist",
      ].includes(name) &&
      arity !== 0
    )
      return "takes no arguments";
    if (["lag", "lead"].includes(name) && (arity < 1 || arity > 3))
      return "requires one to three arguments";
    if (["first_value", "last_value", "ntile"].includes(name) && arity !== 1)
      return "requires one argument";
    if (typeof w === "object" && positionalWindow(w))
      return "cannot use a positional window key";
    if (name === "nth_value" && arity !== 2) return "requires two arguments";
  }
  if (typeof w === "string" || w.base || !w.frame) return;
  const f = w.frame;
  if (f.unit === "GROUPS" && !w.orderBy) return "requires ORDER BY for GROUPS";
  for (const b of [f.start, f.end]) {
    if (!b || b.direction === "CURRENT ROW" || b.offset === "UNBOUNDED")
      continue;
    if (f.unit === "RANGE" && w.orderBy?.length !== 1)
      return "requires exactly one ORDER BY key for a RANGE offset";
    if (b.offset.kind === "Unary" && b.offset.operator === "-")
      return "requires non-negative frame offsets";
    if (b.offset.kind === "Reference")
      return "cannot use a column as a frame offset";
  }
}
