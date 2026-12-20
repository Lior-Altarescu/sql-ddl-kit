import assert from "node:assert/strict";
import { connect } from "./live-client.js";
import { traversals, invalid, render } from "./recursive-cases.js";
import { parseExpression } from "../dist/index.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:");
const db = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
};
const { sql: query, close } = await connect(id, image);
try {
  const run = (sql) => query("SELECT " + sql + ";");

  if (pg) {
    const before = await run(traversals.join(","));
    assert.equal(before, "6|3|3|3|no|1|3|6");
    assert.equal(
      await run(
        traversals
          .map((s) => render(s, db).replace(/ IS NOT NULL$/i, ""))
          .join(","),
      ),
      before,
    );
  }
  const rejected = pg ? invalid : traversals;
  for (const sql of rejected) {
    await assert.rejects(
      () => run(sql),
      (e) => e.isSqlError && /ERROR/.test(e.stderr),
      sql,
    );
    assert.throws(() => parseExpression(sql, db), sql);
  }
  console.log(
    image,
    "recursive traversal",
    pg ? traversals.length : 0,
    "results matched,",
    rejected.length,
    "rejected",
  );
} finally {
  await close();
}
