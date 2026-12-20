import assert from "node:assert/strict";
import { connectSession } from "./session.js";
import { planDeployment } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const target = { dialect, version };
const open = () => connectSession(id, pg, pg ? "public" : "ddl_test");
const db = open(),
  reader = open();
const full =
  "CREATE TABLE risk_probe(id INT PRIMARY KEY, obsolete INT)" +
  (pg ? "" : " ENGINE=InnoDB") +
  ";";
const reduced = full.replace(", obsolete INT", "");
const identity = async () =>
  String(
    (
      await db.query(
        pg
          ? "SELECT pg_relation_filenode('risk_probe') AS storage_id"
          : "SELECT TABLE_ID AS storage_id FROM information_schema.INNODB_TABLES WHERE NAME='ddl_test/risk_probe'",
      )
    )[0].storage_id,
  );
try {
  await db.execute(full);
  await db.execute("INSERT INTO risk_probe VALUES(1,42)");
  const drop = planDeployment(full, reduced, target);
  assert.doesNotMatch(drop.forwardSQL, /ALGORITHM|LOCK=/);
  assert.equal(drop.changes[0].risk.level, "critical");
  assert.equal("lock_mode" in drop.changes[0].risk, false);
  assert.equal(
    drop.changes[0].risk.table_locks,
    pg ? "reads_and_writes_blocked" : "none",
  );
  if (pg) assert.equal(drop.changes[0].risk.table_rewrite, false);
  else assert.equal(drop.changes[0].risk.algorithm, "INSTANT");
  const original = await identity();
  assert.match(original, /^[1-9]\d*$/);
  await reader.execute("BEGIN");
  await reader.query("SELECT * FROM risk_probe");
  await db.execute(
    pg ? "SET lock_timeout='500ms'" : "SET SESSION lock_wait_timeout=1",
  );
  await assert.rejects(db.execute(drop.forwardSQL), /lock (wait )?timeout/i);
  await reader.execute("ROLLBACK");
  assert.equal(
    String((await db.query("SELECT obsolete FROM risk_probe"))[0].obsolete),
    "42",
  );
  await db.execute(drop.forwardSQL);
  assert.equal(await identity(), original);
  if (!pg) {
    // Instant ADD/DROP increments the InnoDB row version without rebuilding.
    const versions = async () =>
      Number(
        (
          await db.query(
            "SELECT TOTAL_ROW_VERSIONS AS versions FROM information_schema.INNODB_TABLES WHERE NAME='ddl_test/risk_probe'",
          )
        )[0].versions,
      );
    assert.equal(await versions(), 1);
    const add = planDeployment(reduced, full, target);
    assert.equal(add.changes[0].risk.algorithm, "INSTANT");
    assert.doesNotMatch(add.forwardSQL, /ALGORITHM|LOCK=/);
    await db.execute(add.forwardSQL);
    assert.equal(await versions(), 2);
    await db.execute(drop.forwardSQL);
    assert.equal(await versions(), 3);
    assert.equal(await identity(), original);
    if (version === "8.4") {
      // Row versions are physical history, invisible in the two definitions.
      assert.match(add.changes[0].risk.reasons.join(" "), /64 row versions/);
      for (let i = 3; i < 64; i++)
        await db.execute(i % 2 ? add.forwardSQL : drop.forwardSQL);
      assert.equal(await versions(), 64);
      assert.equal(await identity(), original);
      // Version 64 leaves the column present. An ordinary DROP can rebuild.
      await db.execute(drop.forwardSQL);
      assert.notEqual(await identity(), original);
      assert.equal(await versions(), 0);
      assert.equal(
        Number((await db.query("SELECT id FROM risk_probe"))[0].id),
        1,
      );
      console.log(
        "MySQL 8.4 default DROP rebuilt after 64 row versions and preserved the key",
      );
    }
    const beforeStored = await identity();
    const stored =
      "CREATE TABLE risk_probe(id INT PRIMARY KEY, amount INT GENERATED ALWAYS AS (id+1) STORED) ENGINE=InnoDB;";
    const generate = planDeployment(reduced, stored, target);
    assert.equal(generate.changes[0].risk.algorithm, "COPY");
    assert.doesNotMatch(generate.forwardSQL, /ALGORITHM|LOCK=/);
    await db.execute(generate.forwardSQL);
    assert.notEqual(await identity(), beforeStored);
    assert.equal(await versions(), 0);
    assert.equal(
      String((await db.query("SELECT amount FROM risk_probe"))[0].amount),
      "2",
    );
    const copied = await identity();
    const removeStored = planDeployment(stored, reduced, target);
    assert.equal(removeStored.changes[0].risk.algorithm, "INSTANT");
    await db.execute(removeStored.forwardSQL);
    assert.equal(await identity(), copied);
    assert.equal(await versions(), 1);

    const virtual = stored.replace("STORED", "VIRTUAL");
    for (const [a, b] of [
      [reduced, virtual],
      [virtual, reduced],
    ]) {
      const plan = planDeployment(a, b, target);
      assert.equal(plan.changes[0].risk.algorithm, "INSTANT");
      await db.execute(plan.forwardSQL);
      assert.equal(await identity(), copied);
    }

    // A computed default on an existing row can require physical work even
    // when evaluating a simple arithmetic expression.
    const computed = reduced.replace("KEY)", "KEY, v INT DEFAULT (1 + 2))");
    const populate = planDeployment(reduced, computed, target);
    assert.notEqual(populate.changes[0].risk.algorithm, "INSTANT");
    await db.execute(populate.forwardSQL);
    assert.notEqual(await identity(), copied);
    assert.equal(Number((await db.query("SELECT v FROM risk_probe"))[0].v), 3);
  }
  assert.equal(String((await db.query("SELECT * FROM risk_probe"))[0].id), "1");
  await db.execute("DROP TABLE risk_probe");
  const decimals = "CREATE TABLE risk_rounding(v DECIMAL(10,3));";
  const rounding = planDeployment(
    decimals,
    decimals.replace("10,3", "10,2"),
    target,
  );
  assert.equal(rounding.changes[0].risk.level, "critical");
  await db.execute(decimals);
  await db.execute("INSERT INTO risk_rounding VALUES(1.236)");
  await db.execute(rounding.forwardSQL);
  assert.equal(
    Number((await db.query("SELECT v FROM risk_rounding"))[0].v),
    1.24,
  );
  await db.execute("DROP TABLE risk_rounding");
  console.log(
    dialect,
    version,
    "lock timeout, metadata-only drop and decimal rounding verified",
    pg ? "" : "default INSTANT add/drop and stored generated column rebuild",
  );
} finally {
  await Promise.all([reader.close(), db.close()]);
}
