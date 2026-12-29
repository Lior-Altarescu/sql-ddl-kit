import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "sql-ddl-kit-diff";
test("public ESM entry point exposes the reviewed API", () => {
  assert.deepEqual(Object.keys(api), [
    "Algorithm",
    "MigrationReviewError",
    "RiskLevel",
    "SchemaDiff",
    "TableLocks",
    "assessImpact",
    "assessRisk",
    "columnOrderQuery",
    "compareTables",
    "diff",
    "diffSchemas",
    "inspectMysqlProgress",
    "introspectMysqlCatalog",
    "introspectPostgresCatalog",
    "introspectSchema",
    "planMigration",
    "planMysqlPrograms",
    "planPreflight",
    "readMysqlContext",
    "readRiskContext",
    "readSnapshot",
    "reviewMysqlCatalog",
    "reviewPostgresCatalog",
    "runPreflight",
    "suggestRenames",
  ]);
  const { TableLocks, Algorithm, RiskLevel, diff, ...functions } = api;
  assert.equal(diff.name, "diff");
  assert.equal(typeof diff.install, "function");
  assert.ok([TableLocks, Algorithm, RiskLevel].every(Object.isFrozen));
  assert.deepEqual(Object.values(RiskLevel), [
    "low",
    "medium",
    "high",
    "critical",
  ]);
  for (const fn of Object.values(functions))
    assert.equal(typeof fn, "function");
});
test("implementation modules remain private", async () => {
  await assert.rejects(import("sql-ddl-kit-diff/dist/render.js"), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
});

test("review and planning APIs are deterministic, serializable and offline", () => {
  for (const target of [
    { dialect: "postgresql", version: "19" },
    { dialect: "mysql", version: "26.10" },
  ]) {
    const before = "CREATE TABLE nodes(id INT PRIMARY KEY);";
    const after = before + "ALTER TABLE nodes ADD COLUMN note VARCHAR(200);";
    for (const fn of [api.diffSchemas, api.planMigration, api.planPreflight]) {
      const report = fn(before, after, target);
      const serialized = JSON.stringify(report);
      assert.equal(JSON.stringify(fn(before, after, target)), serialized);
      assert.equal(JSON.stringify(JSON.parse(serialized)), serialized);
    }
    const result = api.diffSchemas(before, after, target);
    assert.match(result.sql, /ADD COLUMN/);
    assert.equal(result.rollbackSQL, null);
    assert.ok(result.rollbackReason);
    assert.equal(result.risk.changes.length, 1);
    assert.equal(result.risk.level, result.risk.changes[0].level);
    assert.ok(
      !(
        "before" in result.risk.changes[0] || "after" in result.risk.changes[0]
      ),
    );
    assert.deepEqual(api.diffSchemas(before + result.sql, after, target), {
      identical: true,
      sql: "",
      risk: { level: null, changes: [] },
      rollbackSQL: "",
    });
  }
});
test("The public diff has an explicit identity flag and one risk per change", () => {
  const from = "CREATE TABLE recs(id INT PRIMARY KEY);";
  for (const target of [
    { dialect: "mysql", version: "9.7" },
    { dialect: "postgresql", version: "18" },
  ]) {
    assert.equal(
      api.diffSchemas(from, "create table recs ( id int primary key )", target)
        .identical,
      true,
    );
    const r = api.diffSchemas(
      from,
      from + "CREATE INDEX i ON recs(id);",
      target,
    );
    assert.equal(r.identical, false);
    assert.equal("warnings" in r.risk, false);
    assert.doesNotMatch(r.sql + r.rollbackSQL, /CONCURRENTLY|ALGORITHM|LOCK=/);
    const combined = api.diffSchemas(
      "CREATE TABLE recs(id INT, obsolete INT);",
      "CREATE TABLE recs(id INT, other int);",
      target,
    );
    assert.equal(combined.risk.level, "critical");
    assert.equal(combined.identical, false);
    assert.ok(!Object.hasOwn(api, "migrationWarnings"));
  }
});
