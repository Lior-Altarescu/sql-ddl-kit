import { namedCases, invalidNames } from "./window-cases.js";
import { connect } from "./live-client.js";
import assert from "node:assert/strict";
import { validateSchema, inferExpression } from "../dist/index.js";
import { columns, forms, statement, invalid } from "./window-cases.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:"),
  db = { dialect: pg ? "postgresql" : "mysql", version: image.split(":")[1] };
const { sql: run, close } = await connect(id, image);
try {
  const select = (x) =>
    "SELECT " +
    x +
    " FROM (SELECT 1 n, 1 k, 'aa' s UNION ALL SELECT 2,1,'bb' UNION ALL SELECT 3,2,'cc') as samples;";
  for (const x of forms(db)) {
    const { ddl, sql } = statement(x, db);
    assert.equal(inferExpression(x, db, { columns }).valid, true, x);
    assert.equal(await run(select(sql)), await run(select(x)), x);
    await assert.rejects(
      () => run(ddl + ";"),
      (err) =>
        /window|aggregate|group function|disallowed function/i.test(err.stderr),
      x,
    );
    assert.equal(validateSchema(ddl, db).valid, false, x);
  }
  console.log(
    image,
    forms(db).length,
    "window and aggregate result comparisons and DDL rejections matched",
  );
  for (const expr of invalid(db)) {
    assert.equal(inferExpression(expr, db, { columns }).valid, false, expr);
    await assert.rejects(
      () => run(select(expr)),
      (err) => /ERROR(?:\s+\d+|:)/i.test(err.stderr),
      expr,
    );
  }
  console.log(image, invalid(db).length, "invalid windows rejected");

  for (const expr of namedCases) {
    const { sql } = statement(expr, db);
    assert.equal(
      await run("SELECT " + sql + ";"),
      await run("SELECT " + expr + ";"),
      expr,
    );
  }
  for (const expr of invalidNames)
    await assert.rejects(
      () => run("SELECT " + expr + ";"),
      (err) => /ERROR(?:\s+\d+|:)/i.test(err.stderr),
      expr,
    );
  console.log(
    image,
    namedCases.length,
    "named window comparisons,",
    invalidNames.length,
    "invalid names rejected",
  );
} finally {
  await close();
}
