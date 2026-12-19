import assert from "node:assert/strict";
import test from "node:test";
import { planMigration } from "../dist/index.js";
import { typeChecks } from "../dist/preflight-types.js";

const pg = { dialect: "postgresql", version: "18" };
const mysql = { dialect: "mysql", version: "9.7" };
function checks(target, from, to, identifier = "v") {
  const table = (type) => `CREATE TABLE t (${identifier} ${type});`;
  const [change] = planMigration(table(from), table(to), target).changes;
  return typeChecks(change.before, change.after, target);
}

test("character narrowing measures characters and quotes the original identifier", () => {
  assert.deepEqual(checks(pg, "TEXT", "CHARACTER VARYING(10)", '"a""b"'), [
    { kind: "length", predicate: 'CHAR_LENGTH("a""b") > 10' },
  ]);
  assert.deepEqual(checks(mysql, "VARCHAR(30)", "VARCHAR(2)", "`a``b`"), [
    { kind: "length", predicate: "CHAR_LENGTH(`a``b`) > 2" },
  ]);
});

test("integer ranges include signedness, implicit ZEROFILL and exact BIGINT endpoints", () => {
  assert.deepEqual(checks(pg, "integer", "int2"), [
    { kind: "integer-range", predicate: '"v" < -32768 OR "v" > 32767' },
  ]);
  assert.deepEqual(checks(mysql, "INT", "INT UNSIGNED"), [
    { kind: "integer-range", predicate: "`v` < 0" },
  ]);
  assert.deepEqual(checks(mysql, "BIGINT UNSIGNED", "BIGINT"), [
    { kind: "integer-range", predicate: "`v` > 9223372036854775807" },
  ]);
  assert.deepEqual(checks(mysql, "SMALLINT", "MEDIUMINT ZEROFILL"), [
    { kind: "integer-range", predicate: "`v` < 0" },
  ]);
  assert.deepEqual(checks(mysql, "TINYINT UNSIGNED", "INT"), []);
  assert.deepEqual(checks(mysql, "BIGINT", "TINYINT UNSIGNED"), [
    { kind: "integer-range", predicate: "`v` < 0 OR `v` > 255" },
  ]);
});

test("decimal scale loss is reported independently from exact range loss", () => {
  assert.deepEqual(checks(mysql, "DECIMAL(10,3)", "DECIMAL(5,2)"), [
    { kind: "decimal-range", predicate: "`v` < -999.99 OR `v` > 999.99" },
    { kind: "decimal-scale", predicate: "TRUNCATE(`v`, 2) <> `v`" },
  ]);
  assert.deepEqual(checks(mysql, "DECIMAL(10,3)", "DECIMAL(13,4) UNSIGNED"), [
    { kind: "decimal-range", predicate: "`v` < 0" },
  ]);
  assert.deepEqual(
    checks(mysql, "DECIMAL(10,3) UNSIGNED", "DECIMAL(12,4)"),
    [],
  );
  assert.deepEqual(checks(pg, "NUMERIC(5,2)", "NUMERIC"), []);
  assert.deepEqual(checks(pg, "NUMERIC(3,1)", "NUMERIC(6,0)"), [
    { kind: "decimal-scale", predicate: 'TRUNC("v", 0) <> "v"' },
  ]);
  assert.deepEqual(checks(pg, "NUMERIC", "NUMERIC(2,-2)"), [
    {
      kind: "decimal-range",
      predicate: `"v" <> 'NaN'::numeric AND ("v" < -9900 OR "v" > 9900)`,
    },
    { kind: "decimal-scale", predicate: 'TRUNC("v", -2) <> "v"' },
  ]);
  assert.deepEqual(
    checks(pg, "NUMERIC", "NUMERIC(2,4)")[0].predicate,
    `"v" <> 'NaN'::numeric AND ("v" < -0.0099 OR "v" > 0.0099)`,
  );
});

test("distinguishes byte limits, fixed character width and unbounded targets", () => {
  assert.deepEqual(checks(mysql, "VARBINARY(10)", "VARBINARY(4)"), [
    { kind: "length", predicate: "OCTET_LENGTH(`v`) > 4" },
  ]);
  assert.deepEqual(checks(pg, "CHAR(8)", "CHAR"), [
    { kind: "length", predicate: 'CHAR_LENGTH("v") > 1' },
  ]);
  assert.deepEqual(checks(pg, "VARCHAR(12)", "VARCHAR"), []);
  assert.deepEqual(checks(pg, "VARCHAR", "VARCHAR(8)"), [
    { kind: "length", predicate: 'CHAR_LENGTH("v") > 8' },
  ]);
  assert.deepEqual(checks(pg, "VARCHAR(12)", "TEXT"), []);
  assert.deepEqual(checks(mysql, "DECIMAL(5,2)", "DECIMAL(4,1) UNSIGNED")[0], {
    kind: "decimal-range",
    predicate: "`v` < 0 OR `v` > 999.9",
  });
});

test("unsupported conversions require review", () => {
  for (const [a, b] of [
    ["int[]", "int"],
    ["int", "int[]"],
    ["varchar(10)", "char(3)"],
    ["text", "int"],
    ["date", "timestamp"],
    ["json", "jsonb"],
  ])
    assert.equal(checks(pg, a, b), null);
  assert.equal(
    checks(
      mysql,
      "VARCHAR(12) CHARACTER SET latin1",
      "VARCHAR(10) CHARACTER SET utf8mb4",
    ),
    null,
  );
});

test("unexpected normalized type input cannot inject SQL or allocate oversized literals", () => {
  const col = (name, args) => ({
    name: "v",
    dataType: {
      name,
      builtIn: true,
      arguments: args,
      dimensions: [],
      modifiers: [],
    },
  });
  const num = col("numeric", []);
  for (const args of [
    ["1001", "1"],
    ["4", "1001"],
    ["0", "2"],
    ["1", "!"],
    ["invalid", "2"],
  ])
    assert.equal(typeChecks(num, col("numeric", args), pg), null);
  for (const arg of ["-1", "1 OR TRUE"])
    assert.equal(typeChecks(col("text", []), col("varchar", [arg]), pg), null);
  const custom = col("text", []);
  custom.dataType.builtIn = false;
  assert.equal(typeChecks(custom, num, pg), null);
  assert.equal(typeChecks(num, custom, pg), null);
});

test("MySQL TEXT(M) selects a storage tier and does not limit values to M characters", () => {
  assert.deepEqual(checks(mysql, "TEXT(5)", "VARCHAR(10)"), [
    { kind: "length", predicate: "CHAR_LENGTH(`v`) > 10" },
  ]);
});
