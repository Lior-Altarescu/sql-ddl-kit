import { test } from "node:test";
import assert from "node:assert/strict";
import { SchemaDiff } from "../dist/index.js";
const mysql = new SchemaDiff({ dialect: "mysql", version: "8.4" });
const pg = new SchemaDiff({ dialect: "postgresql", version: "19" });
const table = (cols, options = " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") =>
  "CREATE TABLE t(id INT PRIMARY KEY," + cols + ")" + options + ";";
const base = "email VARCHAR(100),age INT";
test("combined edits describe one column, retaining the most severe operation", () => {
  const source = table(base);
  const plan = mysql.compare(source, table("age INT,email VARCHAR(255)"));
  assert.equal(
    plan.sql,
    "ALTER TABLE `t` MODIFY COLUMN `email` VARCHAR(255) AFTER `age`;",
  );
  assert.equal(plan.risk.changes.length, 1);
  const [change] = plan.risk.changes;
  assert.deepEqual(change.changes, ["type", "position"]);
  assert.equal(change.algorithm, "INPLACE");
  assert.equal(change.table_locks, "none");
  assert.equal(plan.rollbackSQL, null);
  const shrink = mysql.compare(source, table("age INT,email VARCHAR(20)"));
  assert.equal(shrink.risk.level, "critical");
  assert.equal(shrink.risk.changes[0].algorithm, "COPY");
  assert.equal(shrink.risk.changes[0].table_locks, "writes_blocked");
  const unknown = mysql.compare(
    table(base, " ENGINE=InnoDB"),
    table("age INT,email VARCHAR(255)", " ENGINE=InnoDB"),
  );
  assert.equal(unknown.risk.changes[0].algorithm, null);
  for (const [cols, expected] of [
    ["age INT,email VARCHAR(100) NOT NULL", ["attributes", "position"]],
    ["age INT,email VARCHAR(120) NOT NULL", ["type", "attributes", "position"]],
    ["age INT,email VARCHAR(150)", ["type", "position"]],
    ["age INT,email VARCHAR(100)", ["position"]],
  ]) {
    assert.deepEqual(
      mysql.compare(source, table(cols)).risk.changes[0].changes,
      expected,
    );
  }
});
test("different names produce destructive replacements regardless of similarity or ordinal", () => {
  for (const d of [mysql, pg])
    for (const [old, next] of [
      ["first_name", "last_name"],
      ["email", "email_address"],
      ["phone", "phone_number"],
      ["name", "name_hash"],
      ["age", "score"],
    ]) {
      const source = table(old + " TEXT", "");
      const desired = table(next + " TEXT,extra INT", "");
      const result = d.compare(source, desired);
      assert.match(result.sql, /DROP COLUMN/);
      assert.match(result.sql, /ADD COLUMN/);
      assert.doesNotMatch(result.sql, /RENAME COLUMN/);
      assert.equal(result.risk.level, "critical");
      assert.equal(result.rollbackSQL, null);
      assert.equal(d.compare(source + result.sql, desired).identical, true);
    }
});
test("PostgreSQL move blocks even an otherwise valid batch", () => {
  const current = table(base, ""),
    next = table("age INT,email VARCHAR(255)", "");
  const move = pg.compare(current, next);
  assert.equal(move.sql, "");
  assert.match(move.rollbackReason, /cannot reorder/);
  const extended = pg.compare(
    current,
    next + "CREATE FUNCTION f(x int) RETURNS integer LANGUAGE sql RETURN x;",
  );
  assert.equal(extended.sql, "");
  assert.equal(extended.identical, false);
});
test("indexes never establish column identity", () => {
  for (const d of [mysql, pg]) {
    const src =
      table("email VARCHAR(100)", "") + "CREATE INDEX ix ON t(email);";
    const desired = src.replaceAll("email", "email_address");
    const plan = d.compare(src, desired);
    assert.match(plan.sql, /DROP COLUMN/);
    assert.match(plan.sql, /ADD COLUMN/);
    assert.equal(plan.rollbackSQL, null);
    assert.equal(d.compare(src + plan.sql, desired).identical, true);
  }
});

test("plain replacements share a statement even when no original column remains", () => {
  for (const d of [mysql, pg]) {
    for (const [source, dest] of [
      ["email TEXT", "email_address TEXT"],
      ["a INT,b INT", "c INT,d INT"],
      ["a INT", "a INT,b TEXT"],
      ["a INT,b TEXT", "a INT"],
    ]) {
      const current = "CREATE TABLE contacts(" + source + ");";
      const desired = "CREATE TABLE contacts(" + dest + ");";
      const plan = d.compare(current, desired);
      assert.equal(plan.sql.split(";").length, 2);
      assert.equal(d.compare(current + plan.sql, desired).identical, true);
    }
  }
});

test("same-name MySQL indexed moves keep the index and the column", () => {
  const a = table("email VARCHAR(100),age INT,INDEX ix(email)");
  const b = table("age INT,email VARCHAR(100),INDEX ix(email)");
  const plan = mysql.compare(a, b);
  assert.doesNotMatch(plan.sql, /DROP|ADD|RENAME/);
  assert.equal(plan.risk.changes[0].table_locks, "none");
  assert.ok(mysql.compare(a + plan.sql, b).identical);
});
test("generated dependencies retain their original planning order", () => {
  const a = table("email VARCHAR(100),g VARCHAR(100) AS (LOWER(email)) STORED");
  const b = a.replaceAll("email", "email_address");
  const plan = mysql.compare(a, b);
  assert.match(plan.sql, /ADD COLUMN[\s\S]+MODIFY COLUMN[\s\S]+DROP COLUMN/);
  assert.ok(mysql.compare(a + plan.sql, b).identical);
});
