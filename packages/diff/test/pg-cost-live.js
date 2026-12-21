import assert from "node:assert/strict";
import { connectSession } from "./session.js";
import { readRiskContext, compareSchemas } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "postgresql");
const target = { dialect, version };
const db = connectSession(id, true, "postgres");
const observer = connectSession(id, true, "postgres");
// Ask the server whether a different session can acquire the table lock
// required by SELECT or UPDATE while the DDL transaction remains open.
async function available(mode) {
  await observer.execute("BEGIN");
  try {
    await observer.execute("LOCK TABLE cost_probe IN " + mode + " MODE NOWAIT");
    return true;
  } catch (error) {
    if (/could not obtain lock on relation/.test(error.message)) return false;
    throw error;
  } finally {
    await observer.execute("ROLLBACK");
  }
}
const query = async (sql) => (await db.query(sql))[0];
const file = async () =>
  (await query("SELECT pg_relation_filenode('cost_probe') AS id")).id;
const table = (field) =>
  "CREATE TABLE cost_probe(id int" + (field ? ", v " + field : "") + ");";
async function verify(before, action, rebuild, zone = "UTC", extra = "") {
  const ddl = table(before) + extra;
  await db.execute("SET TIME ZONE '" + zone + "'");
  const session = await readRiskContext(target, db.query);
  assert.equal(session.options.timeZone, zone);
  const [{ risk }] = compareSchemas(ddl, ddl + action, target, session.options);
  await db.execute(ddl);
  await db.execute("INSERT INTO cost_probe(id) SELECT generate_series(1,100)");
  const previous = await file();
  try {
    await db.execute("BEGIN");
    await db.execute(action);
    const observed = (await file()) !== previous;
    assert.equal(observed, rebuild, action);
    assert.ok(!("algorithm" in risk));
    if (zone === "UTC" || risk.table_rewrite !== null)
      assert.equal(observed, risk.table_rewrite, action);
    const modes = await db.query(
      "SELECT mode FROM pg_locks WHERE pid=pg_backend_pid() AND relation='cost_probe'::regclass AND granted",
    );
    assert.equal("lock_mode" in risk, false);
    const expectedMode = action.startsWith("CREATE INDEX")
      ? "ShareLock"
      : action.includes("VALIDATE CONSTRAINT")
        ? "ShareUpdateExclusiveLock"
        : action.includes("FOREIGN KEY")
          ? "ShareRowExclusiveLock"
          : "AccessExclusiveLock";
    assert.ok(
      modes.some((r) => r.mode === expectedMode),
      action + JSON.stringify(modes),
    );
    const reads = await available("ACCESS SHARE");
    const writes = await available("ROW EXCLUSIVE");
    const impact = !reads
      ? "reads_and_writes_blocked"
      : !writes
        ? "writes_blocked"
        : "none";
    assert.equal(risk.table_locks, impact, action);
  } finally {
    await db.execute("ROLLBACK");
    await db.execute("DROP TABLE cost_probe");
  }
}
try {
  const alter = "ALTER TABLE cost_probe ";
  for (const [definition, rebuild] of [
    ["int", false],
    ["int GENERATED ALWAYS AS IDENTITY", true],
    ["int DEFAULT 1 NOT NULL", false],
    ["timestamp DEFAULT now()", false],
    ["float8 DEFAULT random()", true],
    ["int GENERATED ALWAYS AS (id+1) STORED", true],
  ])
    await verify("", alter + "ADD COLUMN v " + definition, rebuild);
  await verify("varchar(20)", alter + "ALTER COLUMN v TYPE varchar(40)", false);
  await verify("varchar(40)", alter + "ALTER COLUMN v TYPE varchar(20)", true);
  for (const [before, after, rebuild] of [
    ["numeric", "numeric(8)", true],
    ["time", "time(0)", true],
    ["timetz(4)", "timetz(2)", true],
    ["numeric(10,2)", "numeric(11,2)", false],
    ["numeric(10,2)", "numeric(9,2)", true],
    ["numeric(10,2)", "numeric(11,3)", true],
    ["numeric(10,2)", "numeric", false],
    ["timestamp(2)", "timestamp(4)", false],
    ["timestamptz(2)", "timestamptz", false],
    ["time(2)", "time(4)", false],
    ["timetz(2)", "timetz(4)", false],
    ["time", "time(6)", false],
  ])
    await verify(before, alter + "ALTER COLUMN v TYPE " + after, rebuild);
  await verify("int", alter + "ALTER COLUMN v TYPE bigint", true);
  await verify("timestamp", alter + "ALTER COLUMN v TYPE timestamptz", false);
  await verify(
    "timestamp",
    alter + "ALTER COLUMN v TYPE timestamptz",
    true,
    "America/New_York",
  );
  await verify("int", alter + "DROP COLUMN v", false);
  await verify("int", "CREATE INDEX cost_idx ON cost_probe(v)", false);
  await verify(
    "int",
    alter + "ADD CONSTRAINT above_zero CHECK(id>0) NOT VALID",
    false,
  );
  await verify(
    "int",
    alter + "VALIDATE CONSTRAINT above_zero",
    false,
    "UTC",
    alter + "ADD CONSTRAINT above_zero CHECK(id>0) NOT VALID;",
  );
  await verify(
    "int",
    alter + "ADD CONSTRAINT fk FOREIGN KEY(v) REFERENCES cost_parent(id)",
    false,
    "UTC",
    "CREATE TABLE cost_parent(id INT PRIMARY KEY);",
  );
  await db.execute("DROP TABLE cost_parent");
  console.log(
    dialect,
    version,
    "28 lock scenarios, read/write conflicts and physical rewrites verified",
  );
} finally {
  await Promise.all([db.close(), observer.close()]);
}
