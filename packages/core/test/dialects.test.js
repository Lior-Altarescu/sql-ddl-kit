import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, tokenize, SqlSyntaxError } from "../dist/index.js";

const mysql = { dialect: "mysql" };
const pg = { dialect: "postgresql" };

test("dialect selection is local to each call", () => {
  const sql = "CREATE TABLE MixedCase (ID INT)";
  for (const target of [mysql, pg, mysql]) {
    const [table] = parse(sql, target);
    assert.equal(table.name[0], target === pg ? "mixedcase" : "MixedCase");
    assert.equal(
      tokenize('"ID"', target)[0].kind,
      target === pg ? "identifier" : "string",
    );
  }
});

test("comment and string rules stay dialect-specific", () => {
  assert.equal(tokenize("--text", pg).length, 0);
  assert.equal(tokenize("--text", mysql).length, 3);
  assert.equal(tokenize("#text", mysql).length, 0);
  assert.equal(tokenize("#text", pg).length, 2);
  assert.equal(tokenize(String.raw`'a\'b'`, mysql).length, 1);
  assert.throws(() => tokenize(String.raw`'a\'b'`, pg), SqlSyntaxError);
});

for (const [target, sql] of [
  [mysql, "CREATE TABLE t (a INT UNSIGNED ZEROFILL) ENGINE=InnoDB"],
  [mysql, "DROP TEMPORARY TABLE t"],
  [pg, "CREATE TEMP TABLE t (a TIMESTAMP WITH TIME ZONE[])"],
  [pg, "ALTER TABLE IF EXISTS t ADD COLUMN IF NOT EXISTS a INT"],
  [pg, "CREATE TABLE t (a INT REFERENCES parent)"],
]) {
  test(target.dialect + " only — " + sql, () => {
    assert.doesNotThrow(() => parse(sql, target));
    assert.throws(() => parse(sql, target === pg ? mysql : pg), SqlSyntaxError);
  });
}

test("both entry points reject unknown dialects and mismatched versions", () => {
  for (const target of [
    { dialect: "constructor" },
    { ...pg, version: "26.10" },
    { ...mysql, version: "19" },
  ])
    for (const fn of [parse, tokenize])
      assert.throws(() => fn("", target), RangeError);
});
