import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assessImpact, runPreflight } from "../dist/index.js";
import { client } from "./introspect-client.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql",
  target = { dialect, version };
const schema = pg ? "public" : "ddl_test",
  query = client(id, dialect, schema);
const execute = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-NBr", "-uroot", schema]),
    ],
    { input },
  );
const before =
  "CREATE TABLE scale_accounts(id INT PRIMARY KEY, tenant INT NOT NULL, slug VARCHAR(128));";
const after = before.replace("128)", "32) NOT NULL");
const seed = pg
  ? "SELECT i FROM generate_series(1,100000) n(i)"
  : "WITH RECURSIVE n AS (SELECT 0 AS x UNION ALL SELECT x+1 FROM n WHERE x<99) SELECT a.x+100*b.x+10000*c.x+1 AS i FROM n a CROSS JOIN n b CROSS JOIN n c WHERE c.x<10";
execute(
  before +
    "INSERT INTO scale_accounts SELECT i,MOD(i,100),CASE WHEN MOD(i,10000)=0 THEN NULL WHEN MOD(i,10000)=1 THEN REPEAT('z',33) ELSE REPEAT('a',32) END FROM (" +
    seed +
    ") seed;" +
    (pg ? "ANALYZE scale_accounts;" : "ANALYZE TABLE scale_accounts;"),
);
const footprint = await assessImpact(
  before,
  before + "CREATE INDEX scale_tenant ON scale_accounts(tenant);",
  target,
  { query, schema, largeRows: 50000 },
);
assert.equal(footprint.status, "elevated");
const start = performance.now();
const result = await runPreflight(before, after, target, query);
const elapsed = Math.round(performance.now() - start);
assert.equal(result.status, "blocked");
assert.deepEqual(
  Object.fromEntries(result.checks.map((c) => [c.kind, c.count])),
  { "not-null": "10", length: "10" },
);
execute(
  "UPDATE scale_accounts SET slug='repaired' WHERE slug IS NULL OR CHAR_LENGTH(slug)>32;",
);
assert.equal((await runPreflight(before, after, target, query)).status, "pass");
assert.equal(
  Number((await query("SELECT COUNT(*) AS n FROM scale_accounts"))[0].n),
  100000,
);
console.log(
  dialect,
  version,
  "100000 rows, 20 violations, clean after repair, two count queries incl Docker CLI ms",
  elapsed,
  "estimated rows",
  footprint.tables[0].estimatedRows,
);
