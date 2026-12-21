import assert from "node:assert/strict";
import test from "node:test";
import { compareSchemas } from "../dist/analysis.js";
import { mysqlRisk } from "../dist/risk/mysql.js";
const mysql = { dialect: "mysql", version: "9.7" };
const col = (spec) => "CREATE TABLE t(id int primary key,v " + spec + ");";
const shift = (a, b, settings = {}) =>
  mysqlRisk(
    compareSchemas(col(a), col(b), mysql)[0],
    { ...mysql, ...settings },
    {},
  );
test("MySQL VARCHAR shrink requires COPY and accounts for strict conversion behavior", () => {
  for (const sqlMode of [
    undefined,
    "",
    "ANSI",
    ["STRICT_TRANS_TABLES"],
    " traditional ",
    "STRICT_ALL_TABLES",
  ]) {
    const r = shift("varchar(20)", "varchar(3)", { sqlMode });
    assert.equal(
      r.level,
      /strict|traditional/i.test(String(sqlMode)) ? "high" : "critical",
    );
    assert.equal(r.tableRebuild, true);
    assert.equal(r.tableScan, true);
    assert.equal(r.concurrentWrites, false);
    assert.equal(r.concurrentReads, true);
    assert.equal("assumptions" in r, false);
    assert.equal(
      r.reasons[0].includes("SQL mode was omitted"),
      sqlMode === undefined,
    );
    assert.equal(r.algorithm, "COPY");
  }
});
test("MySQL VARCHAR length prefix depends on maximum bytes, not just characters", () => {
  const a = "varchar(63)",
    b = "varchar(64)";
  assert.equal(shift(a, b).tableRebuild, "conditional");
  assert.equal(shift(a, b, { characterSet: "latin1" }).tableRebuild, false);
  assert.equal(shift(a, b, { collation: "utf8mb4_bin" }).tableRebuild, true);
  assert.equal(
    shift(a + " CHARACTER SET utf8mb4", b + " CHARACTER SET utf8mb4", {
      characterSet: "latin1",
    }).tableRebuild,
    true,
  );
  assert.equal(
    shift(a + " COLLATE latin1_bin", b + " COLLATE latin1_bin").tableRebuild,
    false,
  );
  for (const option of ["charset=utf8mb4", "collate=utf8mb4_bin"]) {
    const table = (s) => col(s).replace(";", " ENGINE=InnoDB " + option + ";");
    assert.equal(
      compareSchemas(table(a), table(b), mysql)[0].risk.algorithm,
      "COPY",
    );
  }
});
test("MySQL type changes distinguish metadata, storage width, clipping and rounding", () => {
  const strict = { sqlMode: "STRICT_TRANS_TABLES" };
  assert.equal(shift("int", "int default 10").level, "low");
  assert.equal(shift("int", "int not null", strict).level, "high");
  assert.equal(shift("int", "bigint").level, "high");
  assert.equal(shift("bigint", "int", strict).level, "high");
  assert.equal(shift("int", "int unsigned").level, "critical");
  assert.equal(shift("decimal(7,2)", "decimal(5,2)", strict).level, "high");
  assert.equal(shift("decimal(7,2)", "decimal(7,1)", strict).level, "critical");
  assert.equal(shift("decimal(7,2)", "decimal(7)", strict).level, "critical");
  assert.equal(shift("varchar(20)", "varchar(50) not null").level, "critical");
  assert.equal(shift("char(8)", "varchar(9)").level, "critical");
});
test("MySQL eligibility, specialized indexes, constraints and options", () => {
  const risk = (object, kind, def, ctx = {}) =>
    mysqlRisk({ object, kind, after: def, before: def }, mysql, ctx);
  const column = (constraints = [], ctx = {}) =>
    risk("column", "add", { constraints }, ctx);
  const compressed = { table: { options: { ROW_FORMAT: "COMPRESSED" } } };
  assert.equal(
    column([], { table: { options: { ENGINE: "MyISAM" } } }).level,
    "high",
  );
  assert.equal(column([{ kind: "Null" }]).tableRebuild, "conditional");
  assert.equal(column([{ kind: "Default" }]).tableRebuild, "conditional");
  assert.equal(column([{ kind: "NotNull" }]).level, "high");
  assert.equal(column([], compressed).tableRebuild, true);
  assert.equal(
    column([], { indexes: [{ fulltext: true }] }).tableRebuild,
    true,
  );
  assert.equal(
    column([{ kind: "Generated", storage: "stored" }]).algorithm,
    "COPY",
  );
  assert.equal(
    column([{ kind: "Generated", storage: "virtual" }]).tableRebuild,
    "conditional",
  );
  assert.equal(
    risk("index", "add", { fulltext: true }).tableRebuild,
    "conditional",
  );
  assert.equal(risk("index", "add", { spatial: true }).concurrentWrites, false);
  assert.equal(risk("index", "add", { unique: true }).level, "medium");
  assert.equal(risk("index", "add", {}).lock, "NONE");
  assert.equal(risk("index", "drop", {}).tableScan, false);
  assert.equal(
    risk("constraint", "add", { kind: "PrimaryKey" }).tableRebuild,
    true,
  );
  assert.equal(
    risk("constraint", "drop", { kind: "PrimaryKey" }).algorithm,
    "COPY",
  );
  assert.equal(risk("constraint", "add", { kind: "Unique" }).tableScan, true);
  assert.equal(risk("constraint", "add", { kind: "ForeignKey" }).level, "high");
  assert.equal(risk("columnOrder", "alter").tableRebuild, true);
  assert.equal(risk("partition", "alter").level, "critical");
  assert.equal(risk("option", "alter").level, "high");
});

test("Temporary tables require a copy and drops retain their own work profiles", () => {
  const column = (constraints, table = { options: {} }) =>
    mysqlRisk(
      { object: "column", kind: "add", after: { constraints } },
      mysql,
      { table },
    );
  assert.equal(column([], { temporary: true, options: {} }).algorithm, "COPY");
  assert.equal(column([{ kind: "AutoIncrement" }]).level, "high");
  const drop = (object, before) =>
    mysqlRisk({ object, kind: "drop", before }, mysql, {});
  assert.equal(drop("index", {}).tableScan, false);
  assert.equal(drop("constraint", { kind: "Unique" }).tableScan, false);
  assert.equal(drop("column", { constraints: [] }).tableScan, "conditional");
});
test("MySQL VARBINARY uses byte lengths independently of the session charset", () => {
  for (const [from, to, algorithm] of [
    [63, 64, "INPLACE"],
    [255, 256, "COPY"],
    [256, 300, "INPLACE"],
    [200, 100, "COPY"],
  ]) {
    const profile = shift("varbinary(" + from + ")", "varbinary(" + to + ")", {
      characterSet: "utf8mb4",
    });
    assert.equal(profile.algorithm, algorithm);
    assert.equal(profile.concurrentWrites, algorithm === "INPLACE");
  }
});

test("changing the default while widening a string preserves the length-prefix rule", () => {
  for (const [width, algorithm] of [
    [63, "COPY"],
    [64, "INPLACE"],
  ]) {
    const field = (size, value) =>
      "VARCHAR(" + size + ") COLLATE utf8mb4_bin DEFAULT '" + value + "'";
    const risk = shift(field(width, "old"), field(width + 1, "new"));
    assert.equal(risk.algorithm, algorithm);
    assert.equal(risk.concurrentWrites, algorithm === "INPLACE");
  }
});
