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
