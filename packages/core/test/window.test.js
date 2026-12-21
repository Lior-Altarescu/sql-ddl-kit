import { expressionTargets } from "./expression-targets.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseExpression,
  validateSchema,
  inferExpression,
  parse,
  generate,
} from "../dist/index.js";
import { columns, forms, statement, invalid } from "./window-cases.js";
const pg = { dialect: "postgresql", version: "18" },
  my = { dialect: "mysql" };
for (const db of expressionTargets) {
  test(
    db.dialect +
      " " +
      db.version +
      " aggregate and window expressions round trip and stay out of DDL",
    () => {
      for (const x of forms(db)) {
        const { ddl, generated } = statement(x, db);
        assert.equal(generate(parse(generated, db), db), generated);
        const result = inferExpression(x, db, { columns });
        assert.equal(
          result.valid,
          true,
          x + JSON.stringify(result.diagnostics),
        );
        assert.ok(result.type, x);
        assert.equal(validateSchema(ddl, db).valid, false, x);
      }
    },
  );
}
test("Window references retain names, spans and dependency order", () => {
  const expr =
    "sum(n) filter (where k>0) over (base partition by n,k order by n desc rows between 2 preceding and 1 following)";
  const ast = parseExpression(expr, pg);
  assert.equal(ast.end.offset, expr.length);
  assert.equal(ast.aggregate.over.base, "base");
  assert.equal(ast.aggregate.over.frame.end.offset.text, "1");
  assert.match(statement(expr, pg).sql, /OVER \("base" PARTITION BY/);
  assert.deepEqual(
    inferExpression(expr, pg, { columns }).tree.children.map((n) =>
      expr.slice(n.start.offset, n.end.offset),
    ),
    ["n", "k>0", "n", "k", "n", "2", "1"],
  );
  assert.match(statement("sum(n) over win", pg).sql, /OVER "win"/);
  assert.equal(
    inferExpression("sum(n) over(partition by missing)", pg, { columns }).valid,
    false,
  );
});
test("Malformed aggregate syntax and cross-dialect clauses fail early", () => {
  for (const [db, x] of [
    [pg, "count(distinct *)"],
    [pg, "sum(distinct)"],
    [pg, "sum(n) over(order by n nulls up)"],
    [pg, "sum(n) over(rows 2)"],
    [pg, "sum(n) over(rows unbounded following)"],
    [pg, "sum(n) over(rows 2 following)"],
    [pg, "sum(n) over(rows between current row and 1 preceding)"],
    [pg, "sum(n) over(rows between 2 preceding and unbounded preceding)"],
    [pg, "sum(n) over(rows current row exclude none)"],
    [pg, "sum(distinct n) within group(order by k)"],
    [my, "group_concat(s separator n)"],
    [my, "sum(n) filter(where k)"],
    [my, "sum(n) over(groups current row)"],
    [my, "lag(n) respect nulls"],
    [pg, "lag(n) ignore nulls over ()"],
    [my, "lag(n) ignore nulls over ()"],
    [pg, "lag(n) respect nulls over ()"],
  ])
    assert.throws(() => parseExpression(x, db), x);
});
test("Semantically invalid aggregate expressions", () => {
  for (const [db, x] of [
    [pg, "abs(n) over ()"],
    [pg, "sum(n) filter(where n)"],
    [pg, "rank() filter(where n>0) over ()"],
    [my, "sum(distinct n) over ()"],
    [pg, "sum(n order by k) over ()"],
    [pg, "percentile_cont(.5) within group(order by n) over()"],
    [my, "group_concat(s) over ()"],
  ])
    assert.equal(inferExpression(x, db, { columns }).valid, false, x);
});
test("Invalid frame offsets, ordering, treatment and MySQL window arity", () => {
  for (const db of expressionTargets)
    for (const expr of invalid(db))
      assert.equal(inferExpression(expr, db, { columns }).valid, false, expr);
  assert.equal(
    inferExpression(
      "sum(n) over (rows between 1 preceding and 1 following)",
      pg,
      { columns },
    ).valid,
    true,
  );
});
test("ordered-set FILTER validates the predicate after the sort arguments", () => {
  const sql =
    "percentile_cont(0.5) within group (order by n) filter (where n>0)";
  assert.equal(inferExpression(sql, pg, { columns }).valid, true);
});

import { namedCases, invalidNames } from "./window-cases.js";
test("Named windows stay local to each SELECT arm", () => {
  for (const db of expressionTargets) {
    for (const expr of namedCases) {
      const result = inferExpression(expr, db);
      assert.equal(
        result.valid,
        true,
        expr + JSON.stringify(result.diagnostics),
      );
      assert.equal(
        result.diagnostics.some((d) => d.code === "UNRESOLVED_WINDOW"),
        false,
      );
      const query = parseExpression(expr, db);
      assert.ok(query.select.windows.length);
      const { generated } = statement(expr, db);
      assert.equal(generate(parse(generated, db), db), generated);
    }
    for (const expr of invalidNames)
      assert.equal(inferExpression(expr, db).valid, false, expr);
    for (const expr of [
      "rank() over w",
      "max(1) over (base order by abs(1))",
    ]) {
      const result = inferExpression(expr, db);
      assert.equal(result.valid, null);
      assert.equal(result.diagnostics[0].code, "UNRESOLVED_WINDOW");
    }
  }
  assert.equal(
    inferExpression("(select rank() over WIN window win as ())", my).valid,
    true,
  );
  assert.equal(
    inferExpression(
      "(select rank() over win window win as () union all select rank() over win)",
      pg,
    ).valid,
    false,
  );
});
test("MySQL rejects positional partition keys", () => {
  assert.equal(
    inferExpression("(select rank() over w window w as (partition by 1))", my)
      .valid,
    false,
  );
});
