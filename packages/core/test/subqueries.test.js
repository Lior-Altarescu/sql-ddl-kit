import { expressionTargets } from "./expression-targets.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  parseExpression,
  parse,
  generate,
  inferExpression,
  validateSchema,
} from "../dist/index.js";
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
for (const db of expressionTargets) {
  test(
    db.dialect +
      " " +
      db.version +
      " subqueries preserve SELECT clauses and aliases",
    () => {
      const sqls = [
        "exists(select * from users u where u.id=t.id)",
        "id IN (SELECT x.id FROM x JOIN y ON x.id=y.id)",
        "id NOT IN (SELECT DISTINCT x.id FROM x LEFT OUTER JOIN y USING(id) WHERE x.id IS NOT NULL GROUP BY x.id HAVING count(*)>1 ORDER BY x.id DESC LIMIT 1 OFFSET 1)",
        "EXISTS(SELECT 1 FROM a CROSS JOIN b, c INNER JOIN d ON c.id=d.id)",
        "exists(select a,b from x right join y using (id) order by a asc,b)",
        "id >= ALL (select all a from x union all select 2 union distinct select 3)",
        "id <> SOME (select 3)",
        "id = ANY (select id from x)",
        "(select 2 AS two) + 1 > id",
        "id = (SELECT (SELECT 2))",
        db.dialect === "postgresql"
          ? "exists(select 1 from x full join y using(id) offset 2)"
          : "id = (select x from t limit 2,1)",
        db.dialect === "postgresql"
          ? "array(select 1) = array[1]"
          : "id = (SELECT 1 UNION SELECT 1)",
      ];
      for (const expr of sqls) {
        const ddl = "create table t(id int, check(" + expr + "))";
        const generated = generate(parse(ddl, db), db);
        assert.equal(generate(parse(generated, db), db), generated);
        const r = validateSchema(ddl, db);
        assert.equal(r.valid, false, expr);
        assert.ok(
          r.diagnostics.some((x) => x.code === "DISALLOWED_SUBQUERY"),
          expr,
        );
      }
      const q = parseExpression(
        "exists (select 1 from other o where o.n=t.n)",
        db,
      );
      assert.equal(q.mode, "exists");
      assert.deepEqual(q.select.from, { name: ["other"], alias: "o" });
      assert.deepEqual(q.select.where.right.name, ["t", "n"]);
    },
  );
  test(
    db.dialect +
      " " +
      db.version +
      " rejects malformed SQL inside nested query expressions",
    () => {
      for (const sql of [
        "(SELECT FROM t)",
        "(SELECT 1",
        "(SELECT x FROM WHERE y)",
        "(SELECT x AS FROM y)",
        "(SELECT)",
        "(SELECT 1; DROP TABLE t)",
        "(SELECT x FROM y LEFT JOIN z)",
        "exists(x)",
        "(SELECT x WHERE)",
        "(SELECT a, FROM b)",
        "(SELECT x UNION INSERT INTO y)",
        "(SELECT 1) AS x",
      ])
        assert.throws(() => parseExpression(sql, db), sql);
    },
  );
  test(
    db.dialect +
      " " +
      db.version +
      " never binds columns of a nested table to outer table columns",
    () => {
      const r = inferExpression("(SELECT x FROM u)", db, {
        columns: { x: "int" },
      });
      assert.equal(r.type, undefined);
      assert.deepEqual(
        r.diagnostics.map((d) => d.code),
        ["UNRESOLVED_SUBQUERY"],
      );
      assert.equal(
        inferExpression("exists(select * from t)", db).type,
        db.dialect === "postgresql" ? "boolean" : "int",
      );
      assert.equal(
        inferExpression("(select 2)", db).type,
        db.dialect === "postgresql" ? "integer" : "int",
      );
      assert.equal(inferExpression("(select 2,3)", db).type, "record");
      assert.equal(inferExpression("1>any(select 0)", db).valid, true);
    },
  );
}
test("PostgreSQL subquery arrays and nesting limits", () => {
  assert.equal(
    parseExpression(
      "(SELECT a.x FROM src a JOIN dst b ON a.id=b.id UNION SELECT 2 ORDER BY 1 LIMIT 1" +
        " ".repeat(180) +
        ")",
      pg,
    ).kind,
    "Subquery",
  );
  assert.equal(inferExpression("array(select 1)", pg).type, "integer[]");
  assert.equal(inferExpression("2=any(array(select 1))", pg).valid, true);
  assert.equal(inferExpression("1=any(select true)", pg).valid, false);
  assert.throws(
    () => parseExpression("(SELECT ".repeat(170) + "1" + ")".repeat(170), pg),
    /nesting/,
  );
  assert.equal(
    parseExpression("(select 1 from " + "x".repeat(180) + ")", pg).kind,
    "Subquery",
  );
});
test("derived tables and CTEs use structured queries and share depth limits", () => {
  for (const db of [my, pg]) {
    const expressions = [
      "n > any(with q as (select 1 as v) select v from q)",
      "exists(with recursive seq(n) as (select 1 union all select n+1 from seq where n<5), q as (select n from seq) select * from q)",
      "(select sum(v) from (select n from src) as d(v))",
      "(select count(*) from src a join lateral (select b.id from dst b where b.id=a.id) d on true)",
      ...(db.dialect === "postgresql"
        ? [
            "(with q as materialized (select 1), r as not materialized (select * from q) select * from r)",
            "(select * from (select 1))",
          ]
        : []),
    ];
    for (const e of expressions) {
      const ddl = "CREATE TABLE t(n int, CHECK(" + e + "))";
      const out = generate(parse(ddl, db), db);
      assert.equal(generate(parse(out, db), db), out);
      parseExpression(e.slice(0, -1) + " ".repeat(160) + ")", db);
    }
    for (const e of [
      "(WITH x AS 1 SELECT * FROM x)",
      "(WITH x AS (1) SELECT * FROM x)",
      "(SELECT * FROM LATERAL src)",
      "(WITH q AS (DELETE FROM src) SELECT 1)",
    ])
      assert.throws(() => parseExpression(e, db), e);
    assert.throws(
      () =>
        parseExpression(
          "(WITH q AS ".repeat(170) + "(SELECT 1)" + " SELECT 1)".repeat(170),
          db,
        ),
      /nesting/,
    );
  }
  assert.throws(
    () => parseExpression("(SELECT * FROM (SELECT 1))", my),
    /alias/,
  );
});

test("set operators, sorting and scalar query cardinality", () => {
  for (const db of expressionTargets) {
    const text =
      "(select 1 except all select 2 union select 3 intersect select 3)";
    const ast = parseExpression(text, db);
    assert.deepEqual(
      ast.setOperations.map((s) => s.operator),
      ["EXCEPT", "UNION", "INTERSECT"],
    );
    assert.equal(inferExpression("(select 1,2)", db).valid, false);
    assert.equal(inferExpression("(1,2) IN (select 1,2)", db).valid, true);
    assert.throws(() => parseExpression("(select 1 intersect)", db));
  }
  for (const expr of [
    "(select distinct on (n) n from t order by n nulls first)",
    "(select n from t order by n desc nulls last)",
  ]) {
    const sql = "create table t(n int,check(" + expr + " > 0))";
    const out = generate(parse(sql, pg), pg);
    assert.equal(generate(parse(out, pg), pg), out);
    assert.throws(() => parseExpression(expr, my));
    parseExpression(expr.slice(0, -1) + " ".repeat(180) + ")", pg);
  }
  assert.throws(() => parseExpression("(select 1 order by 1 nulls wrong)", pg));
});
