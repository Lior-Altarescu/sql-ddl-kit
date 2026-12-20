import { namedTable, namedSQL } from "./query-table.js";
import { queryTail, tailSQL } from "./query-tail.js";
import { readTraversal, traversalSQL } from "./recursive.js";
import type { Dialect } from "../dialects/index.js";
import type { DataType } from "sql-ddl-kit-types";
import { tableFunction, functionSQL } from "./table-function.js";
import {
  positionalWindow,
  windowSQL,
  windowSyntax,
  clauseChildren,
} from "./window.js";
import type { Expression, SelectArm, Subquery } from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";

// A nested SELECT has its own namespace. Reuse the scalar grammar for
// expressions while consuming only explicitly supported query clauses.
export function subquery(
  s: Stream,
  dialect: Dialect,
  read: () => Expression,
): Expression {
  const {
    span,
    here,
    eat,
    is,
    need,
    list,
    identifier,
    qualified,
    take,
    peek,
    fail,
  } = s;
  const start = here();
  const pg = dialect.postgresExtensions;
  const mode = eat("EXISTS") ? "exists" : eat("ARRAY") ? "array" : "scalar";
  need("(");
  const reserved = [
    "SELECT",
    "NATURAL",
    "STRAIGHT_JOIN",
    "LOCK",
    "TABLESAMPLE",
    ...(!pg ? ["USE", "FORCE", "IGNORE"] : []),
    "WITH",
    "LATERAL",
    "FROM",
    "WHERE",
    "ORDER",
    "BY",
    "GROUP",
    "HAVING",
    "LIMIT",
    "OFFSET",
    "AS",
    "UNION",
    "JOIN",
    "LEFT",
    "RIGHT",
    "INNER",
    "OUTER",
    "CROSS",
    "FULL",
    "ON",
    "USING",
    "FOR",
    "FETCH",
    "WINDOW",
    "EXCEPT",
    "INTERSECT",
    "INTO",
    "RETURNING",
    "ASC",
    "DESC",
  ];
  function required() {
    if (reserved.some(is)) fail("Expected query expression");
    return read();
  }
  function alias() {
    const explicit = eat("AS");
    if (
      reserved.some(is) ||
      !["word", "identifier"].includes(peek()?.kind ?? "")
    ) {
      if (explicit) fail("Expected alias");
      return {};
    }
    return { alias: identifier() };
  }
  // The callback re-enters expression() with its nesting budget decremented.
  function nested(): Subquery {
    if (!is("(")) return fail("Expected parenthesized SELECT");
    const query = read();
    if (query.kind !== "Subquery" || query.mode !== "scalar")
      return fail("Expected SELECT");
    return query;
  }
  function relation(depth = 0): NonNullable<SelectArm["from"]> {
    if (depth > 150) return fail("Join nesting limit exceeded");
    if (
      is("(") &&
      !["SELECT", "WITH", "VALUES", "TABLE"].includes(
        peek(1)?.text.toUpperCase() ?? "",
      )
    ) {
      take();
      const group = relation(depth + 1);
      const joins = readJoins(depth + 1);
      need(")");
      const label = pg ? alias() : {};
      const columns = label.alias && is("(") ? s.keys() : [];
      return { group, joins, ...label, columns };
    }
    const lateral = eat("LATERAL");
    if (!is("(") && !(pg && is("ONLY"))) {
      const fn = tableFunction(s, dialect, read, lateral, alias);
      if (fn) return fn;
    }
    if (lateral || is("(")) {
      const query = nested();
      const label = alias();
      if (!pg && !label.alias) fail("MySQL derived tables require an alias");
      const columns = label.alias && is("(") ? s.keys() : [];
      return { query, lateral, columns, ...label };
    }
    if (reserved.some(is)) fail("Expected table");
    return namedTable(s, pg, required, alias);
  }
  function readJoins(depth: number) {
    const joins: SelectArm["joins"] = [];

    while (true) {
      if ((!pg || depth === 0) && eat(",")) {
        joins.push({ kind: ",", table: relation(depth) });
        continue;
      }
      const natural = eat("NATURAL");
      const straight = !pg && !natural && eat("STRAIGHT_JOIN");
      const kind = straight
        ? "INNER"
        : !natural && eat("CROSS")
          ? "CROSS"
          : eat("LEFT")
            ? "LEFT"
            : eat("RIGHT")
              ? "RIGHT"
              : pg && eat("FULL")
                ? "FULL"
                : "INNER";
      if (!straight) {
        if (kind === "INNER") {
          if (!eat("INNER") && !natural && !is("JOIN")) break;
        } else if (kind !== "CROSS") eat("OUTER");
        need("JOIN");
      }
      const table = relation(depth);
      const join: SelectArm["joins"][number] = { kind, table };
      if (straight) join.straight = true;
      if (natural) join.natural = true;
      else if (!(pg && kind === "CROSS")) {
        if (!straight && eat("USING")) join.using = s.keys();
        else if (eat("ON")) join.on = required();
        else if (pg || (kind !== "CROSS" && kind !== "INNER"))
          fail("Expected join condition");
      }
      joins.push(join);
    }

    return joins;
  }
  function arm(): SelectArm {
    const empty: SelectArm = {
      distinct: false,
      items: [],
      joins: [],
      groupBy: [],
    };
    if (is("(")) {
      const grouped = nested();
      return { ...empty, grouped, items: grouped.select.items };
    }
    if (is("TABLE")) {
      const token = take();
      return {
        ...empty,
        from: { name: qualified() },
        items: [
          {
            expression: {
              kind: "Literal",
              text: "*",
              start: token.start,
              end: token.end,
            },
          },
        ],
      };
    }
    if (eat("VALUES")) {
      const values = list(() => {
        if (!pg) need("ROW");
        need("(");
        const row = list(required);
        need(")");
        return row;
      });
      if (values.some((r) => r.length !== values[0].length))
        fail("Unequal VALUES row widths");
      return {
        ...empty,
        values,
        items: values[0].map((expression) => ({ expression })),
      };
    }
    need("SELECT");
    const modifiers: NonNullable<SelectArm["modifiers"]> = [];
    let distinct = false;
    let quantified = false;
    while (true) {
      if (
        !quantified &&
        (is("ALL") || is("DISTINCT") || (!pg && is("DISTINCTROW")))
      ) {
        distinct = take().text.toUpperCase() !== "ALL";
        quantified = true;
        continue;
      }
      if (pg) break;
      const option = (
        [
          "STRAIGHT_JOIN",
          "SQL_SMALL_RESULT",
          "SQL_BIG_RESULT",
          "SQL_NO_CACHE",
        ] as const
      ).find(is);
      if (!option) break;
      modifiers.push(option);
      take();
    }
    let distinctOn: Expression[] | undefined;
    if (pg && distinct && eat("ON")) {
      need("(");
      distinctOn = list(required);
      need(")");
    }
    const items = list(() => {
      const wildcard: string[] = [];
      for (let i = 0; peek(i + 1)?.text === "."; i += 2) {
        if (peek(i + 2)?.text === "*") {
          do {
            wildcard.push(identifier());
            need(".");
          } while (!is("*"));
          break;
        }
      }
      if (is("*")) {
        const star = take();
        return {
          ...(wildcard.length ? { wildcard } : {}),
          expression: {
            kind: "Literal" as const,
            text: "*",
            start: star.start,
            end: star.end,
          },
        };
      }
      return { expression: required(), ...alias() };
    });
    const hasFrom = eat("FROM");
    const dual = hasFrom && !pg && eat("DUAL");
    const from = hasFrom && !dual ? relation() : undefined;
    const joins = from ? readJoins(0) : [];
    const where = eat("WHERE") ? required() : undefined;
    const groupBy: Expression[] = [];
    let groupDistinct = false;
    function grouping(depth = 0): Expression {
      if (depth > 150) return fail("Grouping nesting limit exceeded");
      const mark = here();
      if (pg && is("(") && peek(1)?.text === ")") {
        take();
        take();
        return { kind: "List", items: [], ...span(mark) };
      }
      if (pg && is("GROUPING") && peek(1)?.text.toUpperCase() === "SETS") {
        take();
        take();
        need("(");
        const args = list(() => grouping(depth + 1));
        need(")");
        return {
          kind: "Call",
          syntax: "groupingSets",
          name: ["grouping sets"],
          args,
          ...span(mark),
        };
      }
      return required();
    }
    if (eat("GROUP")) {
      need("BY");
      groupDistinct = pg && eat("DISTINCT");
      if (pg && !groupDistinct) eat("ALL");
      groupBy.push(...list(grouping));
    }
    const withRollup = !pg && groupBy.length && eat("WITH");
    if (withRollup) need("ROLLUP");
    const having = eat("HAVING") ? required() : undefined;
    const result: SelectArm = {
      distinct,
      ...(groupDistinct ? { groupDistinct } : {}),
      ...(withRollup ? { withRollup: true } : {}),
      ...(dual ? { dual: true } : {}),
      ...(modifiers.length ? { modifiers } : {}),
      ...(distinctOn ? { distinctOn } : {}),
      items,
      from,
      joins,
      where,
      groupBy,
      having,
    };
    if (eat("WINDOW")) {
      const { spec } = windowSyntax(s, pg, required);
      result.windows = list(() => {
        const name = identifier();
        need("AS");
        need("(");
        return { name, spec: spec() };
      });
    }
    return result;
  }
  const ctes: Subquery["ctes"] = [];
  let recursive = false;
  if (eat("WITH")) {
    recursive = eat("RECURSIVE");
    do {
      const name = identifier();
      const columns = is("(") ? s.keys() : [];
      need("AS");
      let materialized: boolean | undefined;
      if (pg && eat("NOT")) {
        need("MATERIALIZED");
        materialized = false;
      } else if (pg && eat("MATERIALIZED")) materialized = true;
      const cte = { name, columns, materialized, query: nested() };
      if (pg && (is("SEARCH") || is("CYCLE")))
        readTraversal(s, cte, recursive, read);
      ctes.push(cte);
    } while (eat(","));
  }
  const select = arm();
  const setOperations: Subquery["setOperations"] = [];
  while (["UNION", "EXCEPT", "INTERSECT"].some(is)) {
    const operator =
      take().text.toUpperCase() as Subquery["setOperations"][number]["operator"];
    const all = eat("ALL");
    if (!all) eat("DISTINCT");
    setOperations.push({ operator, all, select: arm() });
  }
  const orderBy: Subquery["orderBy"] = [];
  if (eat("ORDER")) {
    need("BY");
    do {
      const expression = required();
      const direction = eat("DESC") ? "DESC" : eat("ASC") ? "ASC" : undefined;
      const key: Subquery["orderBy"][number] = { expression, direction };
      if (pg && eat("NULLS")) {
        key.nulls = eat("FIRST")
          ? "FIRST"
          : eat("LAST")
            ? "LAST"
            : fail("Expected FIRST or LAST");
      }
      orderBy.push(key);
    } while (eat(","));
  }
  const tail = queryTail(s, pg, required, orderBy.length > 0);
  need(")");
  return {
    kind: "Subquery",
    mode,
    recursive,
    ctes,
    select,
    setOperations,
    orderBy,
    ...tail,
    ...span(start),
  };
}

export function queryChildren(q: Subquery): Expression[] {
  function sources(
    from: SelectArm["from"],
    joins: SelectArm["joins"],
  ): (Expression | undefined)[] {
    return [from, ...joins.map((j) => j.table)]
      .flatMap((t): (Expression | undefined)[] => {
        if (!t) return [];
        if ("group" in t) return sources(t.group, t.joins);
        if ("query" in t) return [t.query];
        if ("functions" in t) return t.functions.map((f) => f.call);
        return t.sample ? [...t.sample.args, t.sample.repeatable] : [];
      })
      .concat(joins.map((j) => j.on));
  }
  function expressions(a: SelectArm): (Expression | undefined)[] {
    if (a.grouped) return [a.grouped];
    if (a.values) return a.values.flat();
    return [
      ...sources(a.from, a.joins),
      ...(a.distinctOn ?? []),
      ...a.items.map((i) => i.expression),

      a.where,
      ...a.groupBy,
      a.having,
      ...(a.windows ?? []).flatMap((w) => clauseChildren({ over: w.spec })),
    ];
  }
  return [
    ...q.ctes.flatMap((c) => [
      c.query,
      c.cycle?.values?.to,
      c.cycle?.values?.default,
    ]),
    ...expressions(q.select),
    ...q.setOperations.flatMap((u) => expressions(u.select)),
    ...q.orderBy.map((o) => o.expression),
    q.limit,
    q.offset,
  ].filter((e) => e !== undefined);
}

export function querySQL(
  q: Subquery,
  expr: (e: Expression) => string,
  id: (n: string) => string,
  type: (t: DataType) => string,
  pg: boolean,
): string {
  const alias = (a: { alias?: string }) =>
    a.alias ? " AS " + id(a.alias) : "";
  const columns = (names: string[]) =>
    names.length ? " (" + names.map(id).join(", ") + ")" : "";
  function joinsSQL(joins: SelectArm["joins"]): string {
    let sql = "";
    for (const j of joins) {
      sql +=
        (j.kind === ","
          ? ", "
          : j.straight
            ? " STRAIGHT_JOIN "
            : (j.natural ? " NATURAL " : " ") + j.kind + " JOIN ") +
        table(j.table);
      if (j.on) sql += " ON " + expr(j.on);
      if (j.using) sql += " USING (" + j.using.map(id).join(", ") + ")";
    }

    return sql;
  }
  const table = (t: NonNullable<SelectArm["from"]>): string =>
    "group" in t
      ? "(" +
        table(t.group) +
        joinsSQL(t.joins) +
        ")" +
        alias(t) +
        columns(t.columns)
      : "functions" in t
        ? functionSQL(t, expr, id, type, alias(t), columns(t.columns))
        : "query" in t
          ? (t.lateral ? "LATERAL " : "") +
            expr(t.query) +
            alias(t) +
            columns(t.columns)
          : namedSQL(t, pg, expr, id, alias(t));
  function arm(a: SelectArm) {
    if (a.grouped) return expr(a.grouped);
    if (a.values)
      return (
        "VALUES " +
        a.values
          .map((r) => (pg ? "" : "ROW") + "(" + r.map(expr).join(", ") + ")")
          .join(", ")
      );
    let sql =
      "SELECT " +
      (a.modifiers ? a.modifiers.join(" ") + " " : "") +
      (a.distinct ? "DISTINCT " : "") +
      (a.distinctOn ? "ON (" + a.distinctOn.map(expr).join(", ") + ") " : "") +
      a.items
        .map(
          (i) =>
            (i.wildcard ? i.wildcard.map(id).join(".") + "." : "") +
            expr(i.expression) +
            alias(i),
        )
        .join(", ");
    if (a.dual) sql += " FROM DUAL";
    if (a.from) sql += " FROM " + table(a.from);
    sql += joinsSQL(a.joins);
    if (a.where) sql += " WHERE " + expr(a.where);
    if (a.groupBy.length)
      sql +=
        " GROUP BY " +
        (a.groupDistinct ? "DISTINCT " : "") +
        a.groupBy.map(expr).join(", ");
    if (a.withRollup) sql += " WITH ROLLUP";
    if (a.having) sql += " HAVING " + expr(a.having);
    if (a.windows)
      sql +=
        " WINDOW " +
        a.windows
          .map((w) => id(w.name) + " AS " + windowSQL(w.spec, expr, id))
          .join(", ");
    return sql;
  }
  let sql = "";
  if (q.ctes.length) {
    sql = q.recursive ? "WITH RECURSIVE " : "WITH ";
    sql +=
      q.ctes
        .map(
          (c) =>
            id(c.name) +
            columns(c.columns) +
            " AS " +
            (c.materialized === undefined
              ? ""
              : c.materialized
                ? "MATERIALIZED "
                : "NOT MATERIALIZED ") +
            expr(c.query) +
            traversalSQL(c, expr, id),
        )
        .join(", ") + " ";
  }
  sql += arm(q.select);
  for (const u of q.setOperations)
    sql += " " + u.operator + (u.all ? " ALL " : " ") + arm(u.select);
  if (q.orderBy.length)
    sql +=
      " ORDER BY " +
      q.orderBy
        .map(
          (o) =>
            expr(o.expression) +
            (o.direction ? " " + o.direction : "") +
            (o.nulls ? " NULLS " + o.nulls : ""),
        )
        .join(", ");
  sql += tailSQL(q, expr, id);
  return (
    (q.mode === "exists" ? "EXISTS " : q.mode === "array" ? "ARRAY" : "") +
    "(" +
    sql +
    ")"
  );
}

// Window names belong to a single SELECT arm, never its nested queries.
export function namedWindowIssue(
  q: Subquery,
  pg: boolean,
  children: (e: Expression) => Expression[],
) {
  const key = (name: string) => (pg ? name : name.toLowerCase());
  for (const arm of [q.select, ...q.setOperations.map((u) => u.select)]) {
    const names = new Set<string>();
    for (const w of arm.windows ?? []) {
      if (names.has(key(w.name))) return "Duplicate window " + w.name;
      if (pg && w.spec.base && !names.has(w.spec.base))
        return "Undefined window " + w.spec.base;
      names.add(key(w.name));
    }
    if (!pg)
      for (const w of arm.windows ?? []) {
        if (positionalWindow(w.spec)) return "Positional window key";
        if (w.spec.base && !names.has(key(w.spec.base)))
          return "Undefined window " + w.spec.base;
      }
    const todo = arm.items.map((i) => i.expression);
    while (todo.length) {
      const e = todo.pop()!;
      if (e.kind === "Subquery") continue;
      if (e.kind === "Call") {
        const over = e.aggregate?.over;
        const ref = typeof over === "string" ? over : over?.base;
        if (ref && !names.has(key(ref))) return "Undefined window " + ref;
      }
      for (const child of children(e)) todo.push(child);
    }
  }
}
