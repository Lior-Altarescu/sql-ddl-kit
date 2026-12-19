import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "sql-ddl-kit-diff";
test("new MySQL AUTO_INCREMENT columns and their covering inline indexes share one statement", () => {
  const source = "CREATE TABLE t(v INT PRIMARY KEY)";
  const desired =
    "CREATE TABLE t(v INT PRIMARY KEY, n INT AUTO_INCREMENT, KEY vk(v), KEY nk(n,v))";
  const { sql } = diffSchemas(source, desired, {
    dialect: "mysql",
    version: "9.7",
  });
  assert.match(sql, /ADD COLUMN .n. INT AUTO_INCREMENT, ADD INDEX .nk./);
  assert.equal(sql.match(/.nk./g).length, 1);
});
