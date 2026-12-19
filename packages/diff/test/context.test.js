import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TableLocks,
  Algorithm,
  RiskLevel,
  readRiskContext,
  compareSchemas,
  planDeployment,
  planMigration,
} from "../dist/analysis.js";
const mysql = { dialect: "mysql", version: "9.7" },
  pg = { dialect: "postgresql", version: "18" };
const sql = "CREATE TABLE t(id INT PRIMARY KEY, v VARCHAR(63)) ENGINE=InnoDB;";
const shorter = sql.replace("63", "32");
test("read only the session setting needed by each dialect and validate the server version", async () => {
  for (const target of [pg, mysql]) {
    for (const rows of [
      [],
      [{}],
      [{ version: target.version, setting: null }],
      [{ version: "wrong", setting: "UTC" }],
      [{}, {}],
    ])
      await assert.rejects(
        readRiskContext(target, async () => rows),
        /session setting/,
      );
  }
  await assert.rejects(
    readRiskContext(pg, async () => [{ version: "18", setting: " " }]),
    /session setting/,
  );
  await assert.rejects(
    readRiskContext({ dialect: "mysql" }, async () => [{}]),
    /session setting/,
  );
  for (const setting of ["", "STRICT_TRANS_TABLES"]) {
    const session = await readRiskContext(mysql, async (query) => {
      assert.match(query, /^SELECT .*@@SESSION.sql_mode/);
      return [{ version: "9.7", setting }];
    });
    const [c] = compareSchemas(sql, shorter, session.target, session.options);
    assert.ok(!("validation" in c));
    assert.equal(c.risk.level, setting ? RiskLevel.HIGH : RiskLevel.CRITICAL);
    assert.equal(c.risk.algorithm, Algorithm.COPY);
    assert.equal(c.risk.table_locks, TableLocks.WRITES_BLOCKED);
    assert.deepEqual(Object.keys(c.risk).sort(), [
      "algorithm",
      "level",
      "reasons",
      "table_locks",
    ]);
  }
  const before = "CREATE TABLE t(v timestamp);",
    after = before.replace("timestamp", "timestamptz");
  const [incomplete] = compareSchemas(before, after, pg);
  assert.ok(!("validation" in incomplete));
  assert.equal(incomplete.risk.table_rewrite, null);
  const session = await readRiskContext(pg, async (query) => {
    assert.match(query, /^SELECT .*TimeZone/);
    return [{ version: "18", setting: "UTC" }];
  });
  const [utc] = compareSchemas(before, after, session.target, session.options);
  assert.equal(utc.risk.table_rewrite, false);
  assert.equal(utc.risk.table_locks, TableLocks.READS_AND_WRITES_BLOCKED);
  assert.equal(utc.validation, undefined);
});
test("missing storage facts remain local to the affected change", () => {
  const bare = sql.replace(" ENGINE=InnoDB", "");
  const [unknown] = compareSchemas(bare, bare.replace("63", "32"), mysql);
  assert.ok(!("validation" in unknown));
  assert.equal(unknown.risk.table_locks, null);
  assert.equal(unknown.risk.algorithm, null);
  const wider = sql.replace("63", "64");
  const [missing] = compareSchemas(sql, wider, mysql);
  assert.ok(!("validation" in missing));
  assert.equal(missing.risk.algorithm, null);
  assert.equal(
    compareSchemas(sql, wider, { ...mysql, characterSet: "utf8mb4" })[0].risk
      .algorithm,
    Algorithm.COPY,
  );
  assert.equal(
    compareSchemas(sql, wider, { ...mysql, characterSet: "latin1" })[0].risk
      .algorithm,
    Algorithm.INPLACE,
  );
  const [implicit] = compareSchemas(bare, bare.replace("63", "64"), {
    ...mysql,
    characterSet: "latin1",
  });
  assert.equal(implicit.risk.level, "high");
  assert.ok(!("validation" in implicit));
});
test("Default index risk tracks the dialect and generated SQL", () => {
  const before = "CREATE TABLE t(id INT);";
  for (const target of [pg, mysql]) {
    const src =
      target === mysql ? before.replace(";", " ENGINE=InnoDB;") : before;
    const plan = planDeployment(src, src + "CREATE INDEX ix ON t(id);", target);
    const [change] = plan.changes;
    assert.doesNotMatch(plan.forwardSQL, /CONCURRENTLY|ALGORITHM|LOCK=/);
    if (target === pg) {
      assert.equal(change.risk.table_rewrite, false);
      assert.ok(!("algorithm" in change.risk));
      assert.equal(change.risk.table_locks, TableLocks.WRITES_BLOCKED);
    } else {
      assert.equal(change.risk.algorithm, Algorithm.INPLACE);
      assert.ok(!("table_rewrite" in change.risk));
      assert.equal(change.risk.table_locks, TableLocks.NONE);
    }
    assert.equal(change.validation, undefined);
    assert.ok(!("warnings" in plan));
    assert.deepEqual(plan.summary, { risk: target === pg ? "high" : "medium" });
  }
  const check = planMigration(
    before,
    before + "ALTER TABLE t ADD CONSTRAINT positive CHECK(id>0);",
    pg,
  );
  assert.equal(check.changes[0].risk.table_rewrite, false);
});
test("MyISAM and unknown backing storage cannot mask data loss", () => {
  const legacy = sql.replace("InnoDB", "MyISAM");
  const [change] = compareSchemas(legacy, legacy.replace("63", "32"), mysql);
  assert.equal(change.risk.level, "critical");
  assert.equal(change.risk.algorithm, null);
  assert.ok(!("validation" in change));
});
