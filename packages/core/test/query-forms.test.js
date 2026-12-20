import { parseExpression, parse, generate } from "../dist/index.js";
import { queryForms } from "./query-forms.js";
import { expressionTargets } from "./expression-targets.js";
import assert from "node:assert/strict";
import test from "node:test";
for (const db of expressionTargets)
  test(db.dialect + db.version + " query forms and locking", () => {
    const pg = db.dialect === "postgresql";
    for (const sql of [
      ...queryForms(pg),
      "((select 1)+1)",
      "(select 1 for update of x,y for share)",
      ...(pg
        ? [
            "(select 1 order by 1 fetch first 1 row with ties)",
            "(select 1 offset 1 limit 1)",
          ]
        : [
            "(select 1 from x partition (p1,p2) as a tablesample system(10))",
            "(select values(n))",
            "(select 1 limit 1 offset 0)",
          ]),
    ]) {
      const out = generate(
        parse("create table t(n int,check(" + sql + "))", db),
        db,
      );
      assert.equal(generate(parse(out, db), db), out, sql);
      parseExpression(sql.slice(0, -1) + " ".repeat(190) + sql.slice(-1), db);
    }
    for (const sql of [
      "(select 1 from " + "(".repeat(160) + "a" + ")".repeat(161),
      "(select 1 from (",
      "((select 1",
      "((select 1)",
      "(select 1 for update skip)",
      "(select 1 natural join x on true)",
      ...(pg
        ? [
            "(values (1),(1,2))",
            "(select 1 fetch first row with ties)",
            "(select 1 for update for read only)",
            "(select 1 limit 1,2)",
            "(select 1 from a join b)",
            "(select 1 group by " +
              "grouping sets(".repeat(160) +
              "1" +
              ")".repeat(161),
          ]
        : [
            "(values row(1),row(1,2))",
            "(select 1 limit -1)",
            "(select 1 from x tablesample unsafe(2))",
            "(select 1 limit 2+1)",
            "(select 1 offset 1)",
          ]),
    ])
      assert.throws(() => parseExpression(sql, db), sql);
  });
