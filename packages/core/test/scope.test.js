import assert from "node:assert/strict";
import test from "node:test";
import { inferExpression } from "../dist/index.js";
import { scopeCases } from "./scope-cases.js";
import { expressionTargets } from "./expression-targets.js";

for (const db of expressionTargets) {
  const pg = db.dialect === "postgresql";
  const infer = (q) =>
    inferExpression(q, db, {
      tables: {
        scope_rows: { x: "int" },
        other: { x: "smallint" },
        third: { z: "varchar" },
      },
      columns: { z: "int" },
    });
  test(
    db.dialect +
      " " +
      db.version +
      " scoped projections, set operations, recursive and lateral references",
    () => {
      const expected = [
        ...Array(15).fill(pg ? "integer" : "bigint"),
        ...(pg
          ? ["numeric", "integer[]", "text", "integer", "integer"]
          : ["decimal", "bigint", "varchar", "bigint", "bigint"]),
      ];
      scopeCases(pg).forEach((q, i) => {
        const r = infer(q);
        assert.equal(r.type, expected[i], q);
        assert.equal(r.valid, true, q + JSON.stringify(r.diagnostics));
      });
      for (const [q, type] of [
        [
          "(select a.x from (scope_rows a join other b on a.x=b.x))",
          pg ? "integer" : "bigint",
        ],
        [
          "(select x from scope_rows join (other join scope_rows b using(x)) using(x))",
          pg ? "integer" : "bigint",
        ],
        ["(select z from other)", pg ? "integer" : "bigint"],
        ["(select x from other)", pg ? "smallint" : "int"],
        ["(select a.* from other a, scope_rows b)", pg ? "smallint" : "int"],
        [
          "(select * from scope_rows a join scope_rows b using(x))",
          pg ? "integer" : "bigint",
        ],
        ["(select 1 union (select 2))", pg ? "integer" : "bigint"],
        [
          "(select x from JSON_TABLE('[1]','$[*]' columns(nested path '$' columns (x int path '$'))) j)",
          pg ? "integer" : "bigint",
        ],
        [
          pg ? "(values (1),(2))" : "(values row(1),row(2))",
          pg ? "integer" : "int",
        ],
        ["(select (select x) from other)", pg ? "smallint" : "int"],
        [
          "(select x from scope_rows a natural join scope_rows b)",
          pg ? "integer" : "bigint",
        ],
        [
          "(select x from scope_rows natural join third)",
          pg ? "integer" : "bigint",
        ],
        ["(select max(1) from scope_rows)", pg ? "integer" : "int"],
      ])
        assert.equal(infer(q).type, type, q);
    },
  );
  test(
    db.dialect + " " + db.version + " unresolved and invalid references",
    () => {
      for (const [q, code] of [
        [
          "(select z from scope_rows a join missing b on true)",
          "UNRESOLVED_SUBQUERY",
        ],
        ["(select a.x from scope_rows b)", "UNKNOWN_TABLE"],
        [
          "(select * from missing natural join scope_rows)",
          "UNRESOLVED_SUBQUERY",
        ],
        ["(select b.q from scope_rows b)", "UNKNOWN_COLUMN"],
        ["(select x from scope_rows a,scope_rows b)", "AMBIGUOUS_COLUMN"],
        ["(select z.* from scope_rows a)", "UNKNOWN_TABLE"],
        ["(select 1 union select 1,2)", "SUBQUERY_ARITY"],
        ["(select * from (select 1) a(x,y))", "SUBQUERY_ARITY"],
        ["(select * from scope_rows a,scope_rows b)", "SUBQUERY_ARITY"],
        ["(select * from (select 1) a,other b)", "SUBQUERY_ARITY"],
      ])
        assert.ok(
          infer(q).diagnostics.some((d) => d.code === code),
          q,
        );
    },
  );
}
test("PostgreSQL table functions, traversal outputs and typed values", () => {
  const db = { dialect: "postgresql" };
  const rec =
    "with recursive t(n) as (select 1 union all select n+1 from t where n<3) ";
  for (const [q, type] of [
    ["select * from generate_series(1,2)", "integer"],
    ["select x from generate_series(1,2) as x", "integer"],
    ["select ordinality from unnest(array[1]) with ordinality", "bigint"],
    ["select x from json_to_record('{}') as t(x int)", "integer"],
    ["select column1 from (values (1),(2)) d", "integer"],
    ["select null", "text"],
    [
      "select j.v from ((select 1 as x) a join (select 2 as x) b using(x)) j(v)",
      "integer",
    ],
    [
      "select j.x from ((select 1 as x) a join (select 2) b on true) j",
      "integer",
    ],
    [rec + "search breadth first by n set s select s from t", "record"],
    [rec + "search depth first by n set s select s from t", "record[]"],
    [rec + "cycle n set c using p select c from t", "boolean"],
    [rec + "cycle n set c to 1 default 0 using p select c from t", "integer"],
  ])
    assert.equal(inferExpression("(" + q + ")", db).type, type, q);
});
