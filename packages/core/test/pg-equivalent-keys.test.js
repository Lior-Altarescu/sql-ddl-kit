import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema } from "../dist/index.js";
test("PostgreSQL CREATE TABLE coalesces matching unique keys, preserving explicit names", () => {
  const pg = { dialect: "postgresql" };
  const sql =
    "CREATE TABLE t(id integer primary key unique, x text unique, UNIQUE(x), CONSTRAINT p UNIQUE(id), UNIQUE(id,x));";
  const t = buildSchema(sql, pg).tables[0];
  assert.equal(t.columns[0].constraints.length, 1);
  assert.equal(t.columns[0].constraints[0].name, "p");
  assert.equal(t.columns[1].constraints.length, 1);
  assert.equal(t.constraints.length, 1);
  const later = buildSchema(
    "CREATE TABLE t(id integer primary key); ALTER TABLE t ADD UNIQUE(id);",
    pg,
  ).tables[0];
  assert.equal(later.constraints.length, 1);
  assert.equal(
    buildSchema("CREATE TABLE t(id integer primary key unique)", {
      dialect: "mysql",
    }).tables[0].columns[0].constraints.length,
    2,
  );
});

test("deferrability and timing distinguish PostgreSQL key definitions", () => {
  const t = buildSchema(
    "CREATE TABLE t(x INT PRIMARY KEY, UNIQUE(x) DEFERRABLE, UNIQUE(x) DEFERRABLE INITIALLY DEFERRED)",
    { dialect: "postgresql" },
  ).tables[0];
  assert.equal(t.constraints.length, 2);
});
