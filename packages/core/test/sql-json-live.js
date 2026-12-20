import { connect } from "./live-client.js";
import assert from "node:assert/strict";
import {
  parse,
  generate,
  validateSchema,
  SqlSyntaxError,
} from "../dist/index.js";
import { cases, rejected, ddl } from "./sql-json-cases.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:"),
  db = { dialect: pg ? "postgresql" : "mysql", version: image.split(":")[1] };
const { sql: run, close } = await connect(id, image);
try {
  const values = (sql) =>
    run(
      "DROP TABLE IF EXISTS exprjson;" +
        sql.replace(/;$/, "") +
        ";INSERT INTO exprjson(j,n) VALUES ('{}',1),('{\"n\":3}',2);SELECT x FROM exprjson ORDER BY n;DROP TABLE exprjson;",
    );
  for (const [expr, dt] of cases(pg)) {
    const sql = ddl(pg, expr, dt);
    try {
      const real = await values(sql);
      assert.equal(validateSchema(sql, db).valid, true, expr);
      assert.equal(await values(generate(parse(sql, db), db)), real, expr);
    } catch (e) {
      console.error(expr, e.stderr ?? e.message);
      throw e;
    }
  }
  for (const expr of rejected(pg)) {
    const sql = ddl(pg, expr, "text");
    await assert.rejects(
      () => run("DROP TABLE IF EXISTS exprjson;" + sql + ";"),
      (e) => (pg ? /ERROR:/.test(e.stderr) : /ERROR [0-9]+/.test(e.stderr)),
      expr,
    );
    try {
      assert.equal(validateSchema(sql, db).valid, false, expr);
    } catch (e) {
      if (!(e instanceof SqlSyntaxError)) throw e;
    }
  }
  console.log(
    image,
    cases(pg).length,
    "SQL/JSON round trips,",
    rejected(pg).length,
    "rejections",
  );
} finally {
  await close();
}
