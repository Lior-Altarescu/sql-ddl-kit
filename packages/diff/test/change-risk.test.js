import assert from "node:assert/strict";
import test from "node:test";
import {
  RiskLevel,
  compareSchemas,
  planMigration,
  planDeployment,
  assessRisk,
} from "../dist/analysis.js";
const mysql = { dialect: "mysql", version: "9.7" },
  pg = { dialect: "postgresql", version: "18" };
const a = "CREATE TABLE t(id INT PRIMARY KEY, v VARCHAR(20));";
const b = "CREATE TABLE t(id INT PRIMARY KEY);";
test("risk combines loss and work without a policy gate", () => {
  for (const target of [mysql, pg]) {
    const [c] = compareSchemas(a, b, target);
    assert.equal(c.risk.level, "critical");
    assert.ok(!("blocked" in c));
    assert.ok(!("validation" in c));
    assert.deepEqual(planMigration(a, b, target).changes[0], c);
    assert.equal(
      compareSchemas(b, a, target)[0].risk.level,
      target === pg ? "low" : "high",
    );
    const index = a + "CREATE INDEX ix ON t(v);";
    const build = compareSchemas(a, index, target)[0];
    assert.equal(build.risk.level, "high");
    const plan = planDeployment(a, index, target);
    assert.deepEqual(plan.changes[0].risk, build.risk);
    assert.equal(plan.summary.risk, build.risk.level);
    assert.equal(planMigration(a, a, target).summary.risk, null);
  }
  assert.equal(
    assessRisk({ kind: "rename", object: "table", table: ["t"] }).level,
    "high",
  );
  assert.equal(
    assessRisk({ kind: "drop", object: "table", table: ["t"] }).level,
    "critical",
  );
});
test("mixed changes report the highest risk as a single enum value", () => {
  const plan = planMigration(a, b + "CREATE INDEX by_id ON t(id);", pg);
  assert.deepEqual(plan.summary, {
    risk: RiskLevel.CRITICAL,
  });
});
test("Default MySQL DDL replays without forcing an algorithm or lock", () => {
  for (const [src, dst] of [
    [a, b],
    [b, a],
  ]) {
    const plan = planDeployment(src, dst, mysql);
    assert.doesNotMatch(plan.forwardSQL, /ALGORITHM|LOCK=/);
    assert.deepEqual(compareSchemas(src + plan.forwardSQL, dst, mysql), []);
    assert.equal(plan.summary.risk, plan.changes[0].risk.level);
    if (src === a) assert.equal(plan.summary.risk, "critical");
  }
});
test("PostgreSQL silent rounding is critical even if conversion succeeds", () => {
  for (const [from, to] of [
    ["numeric", "numeric(10)"],
    ["decimal(10,3)", "decimal(10,2)"],
    ["timestamp", "timestamp(0)"],
    ["timestamp(3)", "timestamp(1)"],
  ]) {
    const risk = compareSchemas(
      a.replace("VARCHAR(20)", from),
      a.replace("VARCHAR(20)", to),
      pg,
    )[0].risk;
    assert.equal(risk.level, "critical");
    assert.match(risk.reasons[0], /round/);
  }
});
