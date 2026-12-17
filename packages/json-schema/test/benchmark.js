import { buildSchema } from "sql-ddl-kit";
import { fromSchema } from "../dist/index.js";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
const count = 1000;
for (const dialect of ["mysql", "postgresql"]) {
  const options = { dialect, mode: "insert" };
  const ddl = Array.from(
    { length: count },
    (_, i) =>
      `CREATE TABLE t${i}(id BIGINT PRIMARY KEY, ref INT, name VARCHAR(128) NOT NULL, amount DECIMAL(15,2), details ${dialect === "mysql" ? "JSON" : "JSONB"}, score INT CHECK(score BETWEEN 1 AND 5));`,
  ).join("\n");
  const t = performance.now(),
    db = buildSchema(ddl, options);
  const build = performance.now() - t;
  const samples = [];
  for (let pass = 0; pass < 11; pass++) {
    const start = performance.now();
    const r = fromSchema(db, options);
    samples.push(performance.now() - start);
    assert.equal(Object.keys(r.schemas).length, count);
    assert.equal(r.diagnostics.length, 0);
  }
  console.log(
    dialect,
    count,
    "tables",
    Math.round(build),
    "ms SQL build",
    samples.sort((a, b) => a - b)[5].toFixed(1),
    "ms median conversion",
    Math.round(process.resourceUsage().maxRSS / 1024),
    "MiB process peak RSS",
  );
}
