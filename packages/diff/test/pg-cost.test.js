import test from "node:test";
import assert from "node:assert/strict";
import { compareSchemas } from "../dist/analysis.js";
import { postgresRisk } from "../dist/risk/postgresql.js";
const pg = { dialect: "postgresql", version: "18" };
const table = (v) => "CREATE TABLE t(id INT" + (v ? ",v " + v : "") + ");";
const risk = (before, after, context = {}) =>
  postgresRisk(compareSchemas(before, after, pg)[0], pg, context);
const base = table();
test("PostgreSQL classifies fast defaults, stored generation and unresolved volatility", () => {
  for (const [spec, expected] of [
    ["int", false],
    ["int default 1", false],
    ["timestamp default current_timestamp", false],
    ["timestamp default now()", false],
    ["float8 default random()", true],
    ["float8 default abs(random())", true],
    ["int default abs(1)", false],
    ["int default abs(f())", "conditional"],
    ["int default 1+2", "conditional"],
    ["serial", true],
    ["int generated always as identity", true],
    ["int generated always as (id+1) stored", true],
    ["mydomain", "conditional"],
    ["int default pg_catalog.abs(1)", "conditional"],
  ])
    assert.equal(risk(base, table(spec)).tableRebuild, expected, spec);
  for (const spec of [
    "int not null",
    "int default null not null",
    "int unique",
    "int check(v>0)",
  ])
    assert.equal(risk(base, table(spec)).level, "high", spec);
  assert.equal(risk(table("int"), base).level, "critical");
});
test("PostgreSQL type changes separate validation and storage costs", () => {
  const alter = (a, b, ctx) => risk(table(a), table(b), ctx);
  assert.equal(alter("int", "int not null").tableScan, "conditional");
  assert.equal(alter("int", "int default 1").level, "low");
  assert.equal(
    alter("int", "int generated always as (id+1) stored").tableRebuild,
    "conditional",
  );
  assert.equal(alter("varchar(5)", "varchar").tableRebuild, false);
  assert.equal(alter("varchar", "varchar(5)").tableRebuild, true);
  assert.equal(alter("varchar(5)", "varchar(50) not null").level, "high");
  assert.equal(alter("int", "bigint").tableRebuild, true);
  assert.equal(alter("int", "bigint").level, "high");
  assert.equal(alter("bigint", "int").level, "high");
  assert.equal(alter("int", "text").tableRebuild, "conditional");
  assert.equal(alter("int[]", "bigint[]").tableRebuild, "conditional");
  assert.equal(alter("timestamp", "timestamptz").tableRebuild, "conditional");
  assert.equal(
    alter("timestamp", "timestamptz", { timeZone: "UTC" }).tableRebuild,
    false,
  );
  assert.equal(
    alter("timestamptz", "timestamp not null", { timeZone: "GMT" }).level,
    "high",
  );
  assert.equal(
    alter("timestamp", "timestamptz", { timeZone: "America/New_York" }).level,
    "high",
  );
});
test("PostgreSQL lock profiles distinguish index builds, drops and deferred validation", () => {
  const idx = base + "CREATE INDEX ix ON t(id);";
  assert.equal(risk(base, idx).lock, "SHARE");
  assert.equal(risk(idx, base).lock, "ACCESS EXCLUSIVE");
  assert.equal(
    risk(idx, idx.replace("id);", "id DESC);")).lock,
    "ACCESS EXCLUSIVE",
  );
  assert.equal(risk(base, idx).concurrentWrites, false);
  const check = base + "ALTER TABLE t ADD CONSTRAINT pos CHECK(id>0)";
  assert.equal(risk(check, base).tableScan, false);
  assert.equal(risk(base, check).tableScan, true);
  assert.equal(risk(base, check + " NOT VALID").tableScan, false);
  assert.equal(
    risk(check + " NOT VALID", check).lock,
    "SHARE UPDATE EXCLUSIVE",
  );
  const parent = "CREATE TABLE p(id int primary key);" + base;
  const fk =
    parent + "ALTER TABLE t ADD CONSTRAINT fk FOREIGN KEY(id) REFERENCES p(id)";
  assert.equal(risk(parent, fk).lock, "SHARE ROW EXCLUSIVE");
  assert.equal(risk(parent, fk + " NOT VALID").level, "medium");
  for (const object of ["partition", "option", "columnOrder"])
    assert.equal(
      postgresRisk({ object, table: ["t"], kind: "alter" }, pg, {})
        .tableRebuild,
      "conditional",
    );
});
test("PostgreSQL numeric and temporal type modifiers distinguish wider precision from a scale change", () => {
  for (const [from, to, level, rewrite] of [
    ["numeric", "numeric(8)", "critical", true],
    ["time", "time(0)", "critical", true],
    ["timetz(4)", "timetz(2)", "critical", true],
    ["numeric(8,2)", "numeric(9,2)", "low", false],
    ["numeric(8,2)", "numeric(9,3)", "high", true],
    ["numeric(8,2)", "numeric(7,2)", "high", true],
    ["numeric(8,2)", "numeric", "low", false],
    ["time(2)", "time(4)", "low", false],
    ["timestamp(2)", "timestamp(5) not null", "high", false],
  ]) {
    const profile = risk(table(from), table(to));
    assert.equal(profile.level, level);
    assert.equal(profile.tableRebuild, rewrite);
    assert.equal(profile.lock, "ACCESS EXCLUSIVE");
  }
});
