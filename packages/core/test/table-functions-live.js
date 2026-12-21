import assert from "node:assert/strict";
import { connect } from "./live-client.js";
import { cases, regenerate, invalid } from "./table-function-fixtures.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:");
const db = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
};
const { sql: run, close } = await connect(id, image);
try {
  const expressions = cases(pg);
  for (const source of expressions) {
    const regenerated = regenerate(source, db);
    assert.equal(
      await run("select " + regenerated + ";"),
      await run("select " + source + ";"),
      source,
    );
  }
  console.log(image, expressions.length, "table function results matched");
  for (const from of invalid(pg)) {
    await assert.rejects(
      () => run("select * from " + from + ";"),
      (e) => e.isSqlError && /ERROR/.test(e.stderr),
      from,
    );
  }
  console.log(image, invalid(pg).length, "invalid table functions rejected");
} finally {
  await close();
}
