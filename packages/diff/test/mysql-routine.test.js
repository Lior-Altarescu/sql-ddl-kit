import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSchemas } from "sql-ddl-kit-diff";
const mysql = { dialect: "mysql", version: "9.7" };
const opts = { mysqlDefiner: { user: "app", host: "localhost" } };
const block =
  "DELIMITER //\nCREATE DEFINER=`app`@`localhost` FUNCTION `multiply`(x int,\n y int) RETURNS int(11) DETERMINISTIC\nBEGIN\n RETURN x*y;\nEND//\nDELIMITER ;\n";
const plan = (sql, source = "", options = opts) =>
  diffSchemas(source, sql, mysql, options);
test("MySQL function uses one explicit definer and returns a single server statement", () => {
  const result = plan(block);
  assert.equal(result.risk.level, "critical");
  assert.equal(result.risk.changes[0].object, "function");
  assert.equal(result.risk.changes[0].table_locks, null);
  assert.equal("lock_mode" in result.risk.changes[0], false);
  assert.equal(result.rollbackSQL, null);
  assert.ok(result.rollbackReason);
  assert.match(result.risk.changes[0].reasons[0], /app@localhost/);
  assert.doesNotMatch(result.sql, /DELIMITER/);
  assert.match(result.sql, /BEGIN\n RETURN x\*y;\nEND;$/);
  const table = "CREATE TABLE t(id INT);\n";
  assert.equal(plan(table + block, table).sql, result.sql);
  assert.equal(plan(block + table, table).sql, result.sql);
  assert.match(
    plan(block.replace("(11)", "").replace("x*y", "x + y")).sql,
    /RETURN x \+ y/,
  );
});
test("MySQL routines reject unapproved definers, mixed operations and other SQL", () => {
  assert.throws(() => plan(block, "", {}), /mysqlDefiner/);
  for (const sql of [
    block.replace("app", "admin"),
    block.replace("localhost", "%"),
    block.replace("x*y", "x * unknown"),
    block.replace("x*y", "x + 1"),
    block.replace("x*y", "x * TRUE"),
    block.replace("x*y", "x + SLEEP(5)"),
    block.replace("x*y", "x; DROP TABLE t; RETURN y"),
    block.replace("x*y", "x /*!80000 + 123 */ + y"),
    block.replace("x*y", "x-- y"),
    block.replace("x int", "Y int"),
    block.replace("x*y", "(SELECT id FROM t)"),
    block + block,
    block + "DROP TABLE t;",
    "CREATE TABLE t(id INT);\n" + block,
    "SELECT 1\n" + block,
    block.replace("multiply", "f`(); DROP TABLE t; --"),
  ])
    assert.throws(() => plan(sql));
  assert.throws(() => plan(block, "", { ...opts, transaction: true }));
  const unrelated = "DROP TABLE t;\n";
  assert.throws(() => plan(unrelated + block, unrelated));
});
