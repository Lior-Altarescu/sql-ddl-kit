import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";
import { mysqlRisk } from "../dist/risk/mysql.js";

const mysql = { dialect: "mysql", version: "9.7" };
const pg = { dialect: "postgresql", version: "18" };
const table = (suffix = "") =>
  "CREATE TABLE t(id INT PRIMARY KEY" + suffix + ") ENGINE=InnoDB;";

test("default column DDL predicts eligible INSTANT changes without guaranteeing them", () => {
  const a = table(),
    b = table(", age INT DEFAULT 1");
  for (const [source, desired, level] of [
    [a, b, "low"],
    [b, a, "critical"],
  ]) {
    const { risk, sql } = diffSchemas(source, desired, mysql);
    assert.doesNotMatch(sql, /ALGORITHM|LOCK/);
    const [change] = risk.changes;
    assert.equal(change.level, level);
    assert.equal(change.algorithm, "INSTANT");
    assert.equal(change.table_locks, "none");
    assert.match(change.reasons.join(" "), /rebuild/);
  }
});

test("default index DDL has dialect-specific write and lock profiles", () => {
  for (const target of [mysql, pg]) {
    const a =
      target === mysql
        ? table(", age INT")
        : "CREATE TABLE t(id INT PRIMARY KEY, age INT);";
    const { risk, sql, rollbackSQL } = diffSchemas(
      a,
      a + "CREATE INDEX age_idx ON t(age);",
      target,
    );
    assert.doesNotMatch(sql + rollbackSQL, /CONCURRENTLY|ALGORITHM|LOCK/);
    const [change] = risk.changes;
    assert.equal("lock_mode" in change, false);
    if (target === mysql) {
      assert.equal(change.algorithm, "INPLACE");
      assert.equal(change.table_locks, "none");
      assert.equal(change.level, "medium");
    } else {
      assert.equal(change.table_rewrite, false);
      assert.equal(change.table_locks, "writes_blocked");
      assert.equal(change.level, "high");
    }
  }
});

test("temporary tables use COPY for indexes and column additions", () => {
  const context = { table: { temporary: true, options: { ENGINE: "InnoDB" } } };
  for (const object of ["column", "index"]) {
    const risk = mysqlRisk(
      { kind: "add", object, after: { constraints: [] } },
      mysql,
      context,
    );
    assert.equal(risk.algorithm, "COPY");
    assert.equal(risk.concurrentWrites, false);
  }
});

test("literal and computed defaults have different INSTANT eligibility", () => {
  const change = (definition) =>
    diffSchemas(table(), table(", " + definition), mysql).risk.changes[0];
  assert.equal(change("age INT NOT NULL DEFAULT 1").algorithm, "INSTANT");
  assert.equal(change("age INT DEFAULT (1 + 2)").algorithm, null);
});

test("stored generated values require copying only on add while eligible drops use INSTANT", () => {
  for (const storage of ["STORED", "VIRTUAL", ""]) {
    const a = table(),
      b = table(", v INT GENERATED ALWAYS AS (id + 1) " + storage);
    const [add] = diffSchemas(a, b, mysql).risk.changes;
    const [drop] = diffSchemas(b, a, mysql).risk.changes;
    assert.equal(add.algorithm, storage === "STORED" ? "COPY" : "INSTANT");
    assert.equal(drop.algorithm, "INSTANT");
    assert.equal(drop.level, "critical");
  }
  const context = { table: { options: { ENGINE: "InnoDB" }, partitionBy: {} } };
  assert.equal(
    mysqlRisk(
      {
        kind: "add",
        object: "column",
        after: { constraints: [{ kind: "Generated", storage: "virtual" }] },
      },
      mysql,
      context,
    ).algorithm,
    "DEFAULT",
  );
});

test("InnoDB instant row version limits depend on the server release", () => {
  for (const [version, limit] of [
    ["8.4", 64],
    ["9.7", 255],
    ["26.7", 255],
    ["26.10", 255],
  ]) {
    const config = { dialect: "mysql", version };
    const before = table();
    const after = table(", age INT");
    for (const [a, b] of [
      [before, after],
      [after, before],
    ]) {
      const plan = diffSchemas(a, b, config);
      const change = plan.risk.changes[0];
      assert.equal(change.algorithm, "INSTANT");
      assert.ok(
        change.reasons.some((reason) =>
          reason.includes(limit + " row versions"),
        ),
      );
      assert.doesNotMatch(plan.sql, /ALGORITHM|LOCK=/);
    }
  }
});

test("MySQL 8.4 rejects unsupported VECTOR before generating DDL", () => {
  assert.throws(
    () =>
      diffSchemas("", "CREATE TABLE t(v VECTOR(3));", {
        dialect: "mysql",
        version: "8.4",
      }),
    /VECTOR is not available/,
  );
});

test("InnoDB table options and complete partition layouts have distinct costs", () => {
  const change = (source, desired) =>
    diffSchemas(source, desired, mysql).risk.changes[0];
  const base = table(),
    set = (s) => base.replace(";", " " + s + ";");
  const partition = set("PARTITION BY HASH(id) PARTITIONS 2");
  for (const risk of [change(base, partition), change(partition, base)]) {
    assert.equal(risk.algorithm, "COPY");
    assert.equal(risk.table_locks, "writes_blocked");
  }
  assert.equal(change(base, set("COMMENT='sale'")).level, "low");
  assert.equal(change(base, set("ROW_FORMAT=COMPACT")).algorithm, "INPLACE");
  assert.equal(change(base, set("AUTO_INCREMENT=5")).algorithm, null);
  for (const index of ["FULLTEXT", "SPATIAL"]) {
    const ddl =
      table(", v " + (index === "FULLTEXT" ? "TEXT" : "POINT NOT NULL")) +
      "CREATE " +
      index +
      " INDEX ix ON t(v);";
    assert.equal(
      change(ddl, ddl.replace("InnoDB", "InnoDB ROW_FORMAT=DYNAMIC")).algorithm,
      null,
    );
  }
});
