import test from "node:test";
import assert from "node:assert/strict";
import { parse, generate, buildSchema } from "../dist/index.js";

const mysql = { dialect: "mysql" };
test("KEY_BLOCK_SIZE retains explicit zero in standalone and mixed ALTERs", () => {
  const base =
    "CREATE TABLE t(id INT PRIMARY KEY,c INT) ENGINE=InnoDB KEY_BLOCK_SIZE=8;";
  for (const action of [
    "KEY_BLOCK_SIZE=0",
    "ADD INDEX i(id), key_block_size 0",
  ]) {
    const statements = parse("ALTER TABLE t " + action + ";", mysql);
    assert.equal(statements[0].options.KEY_BLOCK_SIZE, "0");
    const sql = generate(statements, mysql);
    assert.match(sql, /KEY_BLOCK_SIZE=0/);
    if (action.startsWith("ADD")) assert.match(sql, /ADD INDEX/);
    assert.equal(generate(parse(sql, mysql), mysql), sql);
    assert.equal(
      buildSchema(base + sql, mysql).getTable(["t"]).options.KEY_BLOCK_SIZE,
      "0",
    );
  }
  for (const value of ["-1", "1.5", "'0'", ""]) {
    assert.throws(
      () => parse("ALTER TABLE t KEY_BLOCK_SIZE=" + value + ";", mysql),
      /KEY_BLOCK_SIZE/,
    );
  }
});

test("CREATE TABLE comma errors identify the token and correction", () => {
  assert.throws(
    () => parse("CREATE TABLE t(\nid INT\nc INT);", mysql),
    /Missing comma before c.*Insert ',' before c at 3:1/,
  );
  assert.throws(
    () => parse("CREATE TABLE t(\nid INT,\nc INT,\n);", mysql),
    /Trailing comma ',' .*Remove the comma at 3:6/,
  );
});
