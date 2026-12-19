import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, generate, validateSchema } from "../dist/index.js";
test("standalone spatial indexes retain their method only in MySQL", () => {
  const mysql = { dialect: "mysql" };
  const sql = "CREATE SPATIAL INDEX geo ON places(location);";
  const tree = parse(sql, mysql);
  assert.equal(tree[0].spatial, true);
  assert.match(generate(tree, mysql), /CREATE SPATIAL INDEX/);
  assert.throws(() => parse(sql, { dialect: "postgresql" }));
  for (const modifier of [
    "UNIQUE SPATIAL",
    "FULLTEXT SPATIAL",
    "UNIQUE FULLTEXT",
    "SPATIAL UNIQUE",
  ])
    assert.throws(() => parse(sql.replace("SPATIAL", modifier), mysql));
});

test("MySQL spatial indexes require one non-null geometry column", () => {
  const check = (cols, key = "a") =>
    validateSchema(
      "CREATE TABLE places(" +
        cols +
        "); CREATE SPATIAL INDEX geo ON places(" +
        key +
        ");",
      { dialect: "mysql" },
    );
  assert.equal(check("a POINT NOT NULL").valid, true);
  for (const [cols, key] of [
    ["a INT NOT NULL"],
    ["a POINT"],
    ["a POINT NOT NULL", "a(4)"],
    ["a POINT NOT NULL,b POINT NOT NULL", "a,b"],
    ["a POINT NOT NULL", "((a))"],
  ]) {
    const result = check(cols, key);
    assert.ok(
      result.diagnostics.some((d) => d.code.startsWith("INDEX_SPATIAL")),
      JSON.stringify(result.diagnostics),
    );
  }
});
