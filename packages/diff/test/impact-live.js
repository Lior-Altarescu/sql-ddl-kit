import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assessImpact } from "../dist/index.js";
import { client } from "./introspect-client.js";

const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const pg = dialect === "postgresql";
const schema = pg ? "public" : "ddl_test";
const query = client(id, dialect, schema);
const before =
  "CREATE TABLE impact_orders(id INT PRIMARY KEY, note VARCHAR(256));";
const after = before + "CREATE INDEX impact_note ON impact_orders(note);";
const execute = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-uroot", schema]),
    ],
    { input },
  );
execute(
  before +
    (pg
      ? "INSERT INTO impact_orders SELECT i,repeat('x',200) FROM generate_series(1,4096) i;VACUUM (ANALYZE) impact_orders;"
      : "INSERT INTO impact_orders WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i+1 FROM n WHERE i<512) SELECT i+512*j,repeat('x',200) FROM n CROSS JOIN (SELECT 0 AS j UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7) AS batches; ANALYZE TABLE impact_orders;"),
);
const report = await assessImpact(before, after, target, {
  schema,
  query,
  largeRows: 100,
});
assert.equal(report.status, "elevated", JSON.stringify(report.tables));
const [stats] = report.tables;
assert.ok(BigInt(stats.estimatedRows) > 100n);
assert.ok(BigInt(stats.totalBytes) > 0n);
assert.ok(!("warnings" in stats));
const [data] = await query("SELECT COUNT(*) AS n FROM impact_orders");
assert.equal(Number(data.n), 4096);
const bytes = await query(
  pg
    ? "SELECT (pg_table_size('impact_orders') + pg_indexes_size('impact_orders'))::text AS bytes"
    : "SELECT CAST(SUM(DATA_LENGTH+INDEX_LENGTH) AS CHAR) AS bytes FROM information_schema.PARTITIONS WHERE TABLE_SCHEMA=database() AND TABLE_NAME='impact_orders'",
);
assert.equal(stats.totalBytes, bytes[0].bytes);
const small = await assessImpact(before, after, target, { schema, query });
assert.equal(small.status, "review");
const missing = await assessImpact(
  before.replaceAll("impact_orders", "absent_orders"),
  after.replaceAll("impact_orders", "absent_orders"),
  target,
  { schema, query },
);
assert.equal(missing.status, "unknown");
if (pg) {
  const root = "CREATE TABLE impact_root(id INT) PARTITION BY RANGE(id);";
  execute(
    root +
      "CREATE TABLE impact_leaf PARTITION OF impact_root FOR VALUES FROM (0) TO (100);",
  );
  const partitioned = await assessImpact(
    root,
    root + "CREATE INDEX root_ix ON impact_root(id);",
    target,
    { schema, query },
  );
  assert.equal(partitioned.status, "unknown");
}
console.log(
  dialect,
  version,
  "4096 rows, estimated",
  stats.estimatedRows,
  "bytes",
  stats.totalBytes,
  "thresholds and unknown stats passed",
);
