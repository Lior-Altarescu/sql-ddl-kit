import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectMysqlProgress, planDeployment } from "../dist/analysis.js";

const target = { dialect: "mysql", version: "9.7" };
const snapshot = (sql) => ({
  ...target,
  format: "sql-ddl-kit-diff/v1",
  schema: "app",
  sql,
});
const before = snapshot("CREATE TABLE docs(id INT PRIMARY KEY) ENGINE=InnoDB;");
const first = "CREATE INDEX `a;one` ON docs(id);";
const second = "CREATE INDEX z ON docs(id);";
const after = before.sql + first + second;
const approvedSQL = planDeployment(before, after, target).forwardSQL;
const inspect = (observed) =>
  inspectMysqlProgress(before, after, observed, target, { approvedSQL });

test("MySQL progress matches only complete ordered catalog prefixes", () => {
  for (const [extra, status, matchedStatements] of [
    ["", "initial", 0],
    [first, "partial", 1],
    [first + second, "complete", 2],
    [second, "diverged", null],
    [first + "CREATE TABLE other(id INT);", "diverged", null],
  ])
    assert.deepEqual(inspect(snapshot(before.sql + extra)), {
      status,
      matchedStatements,
      totalStatements: 2,
    });
});

test("MySQL progress rejects unrelated snapshots, empty and changed plans", () => {
  assert.throws(() => inspect({ ...before, schema: "other" }), /same database/);
  assert.throws(() => inspect({ ...before, version: "26.10" }), /target/);
  assert.throws(
    () =>
      inspectMysqlProgress(
        before,
        after,
        before,
        { dialect: "postgresql" },
        { approvedSQL },
      ),
    /requires MySQL/,
  );
  for (const desired of [before.sql, before.sql + first])
    assert.throws(
      () =>
        inspectMysqlProgress(before, desired, before, target, { approvedSQL }),
      /approved deployment/,
    );
});

test("MySQL progress requires exact ordering for destructive SQL", () => {
  assert.throws(
    () =>
      inspectMysqlProgress(before, after, before, target, {
        approvedSQL: approvedSQL.split("\n").reverse().join("\n"),
      }),
    /approved deployment/,
  );
  const original = snapshot(
    "CREATE TABLE docs(id INT PRIMARY KEY, secret INT) ENGINE=InnoDB;",
  );
  const drop = planDeployment(original, before.sql, target);
  const report = inspectMysqlProgress(original, before.sql, before, target, {
    approvedSQL: drop.forwardSQL,
  });
  assert.deepEqual(report, {
    status: "complete",
    matchedStatements: 1,
    totalStatements: 1,
  });
});
