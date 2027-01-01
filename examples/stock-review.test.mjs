import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "sql-ddl-kit-diff";

const target = { dialect: "mysql", version: "8.4" };
const current = "CREATE TABLE books (id INT PRIMARY KEY, stock INT NOT NULL);";

test("an unchanged schema produces no migration", () => {
  const plan = diffSchemas(current, current, target);
  assert.equal(plan.identical, true);
  assert.equal(plan.risk.changes.length, 0);
});

test("a missing stock column needs a data-loss review", () => {
  const desired = "CREATE TABLE books (id INT PRIMARY KEY);";
  const plan = diffSchemas(current, desired, target);
  assert.equal(plan.risk.level, "critical");
  assert.match(plan.sql, /DROP COLUMN `stock`/);
  console.log(plan.risk.level, plan.sql);
});
