import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse, tokenize, SqlSyntaxError } from "../dist/index.js";

for (const [dialect, versions] of Object.entries({
  mysql: ["8.4", "9.7", "26.7", "26.10"],
  postgresql: ["18", "19"],
})) {
  const sql = readFileSync(new URL(dialect + ".sql", import.meta.url), "utf8");
  for (const version of versions)
    test(dialect + " " + version, () => {
      const [accounts, orders, add, rename, remove, drop] = parse(sql, {
        dialect,
        version,
      });
      assert.equal(accounts.columns[1].constraints[1].kind, "Unique");
      assert.deepEqual(orders.columns[2].dataType.arguments, ["10", "2"]);
      assert.equal(
        orders.columns[3].constraints[0].expression,
        "round(amount * 0.2, 2)",
      );
      assert.equal(orders.constraints[0].name, "positive");
      const fk =
        dialect === "mysql"
          ? orders.constraints[1]
          : orders.columns[1].constraints[0];
      assert.deepEqual(fk.table, accounts.name);
      assert.equal(fk.actions, "ON DELETE CASCADE");
      assert.equal(add.actions[1].column.constraints[0].expression, "0");
      assert.equal(rename.actions[0].to, "details");
      assert.equal(remove.actions[0].name, "priority");
      assert.deepEqual(drop.names, [orders.name, accounts.name]);
      if (dialect === "mysql") {
        assert.equal(accounts.options.CHARSET, "utf8mb4");
        assert.equal(
          accounts.columns[2].dataType.arguments[1],
          "'closed, archived'",
        );
      } else {
        assert.deepEqual(accounts.name, ["public", "Accounts"]);
        assert.equal(
          accounts.columns[0].constraints[0].generation,
          "by default",
        );
        assert.equal(
          accounts.columns[2].constraints[0].expression,
          "'{}'::text[]",
        );
        assert.equal(accounts.columns[3].constraints[0].expression, "now()");
      }
    });
}
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
test("quoted names, comments, dollar strings and positions", () => {
  const sql =
    '/* a /* b */ c */\r\nCREATE TABLE Foo ("x""y" text DEFAULT $q$);,$q$);';
  const [table] = parse(sql, pg);
  assert.deepEqual(table.start, {
    line: 2,
    column: 1,
    offset: sql.indexOf("CREATE"),
  });
  assert.deepEqual(table.name, ["foo"]);
  assert.equal(table.columns[0].name, 'x"y');
  assert.equal(table.columns[0].constraints[0].expression, "$q$);,$q$");
  assert.equal(
    sql.slice(table.start.offset, table.end.offset),
    sql.split("\n")[1].slice(0, -1),
  );
  assert.equal(tokenize("# hi\n`a``b`", my)[0].kind, "identifier");
});
for (const [target, sql] of [
  [my, "CREATE TABLE t (id int,)"],
  [pg, "CREATE TABLE t (id int AUTO_INCREMENT)"],
  [my, "CREATE TABLE t (id int GENERATED ALWAYS AS IDENTITY)"],
  [pg, "CREATE TABLE t (a int CHECK ((a>2))"],
  [pg, "SELECT 1"],
  [pg, "/*"],
  [my, "'abc"],
  [my, "/*! SELECT 1 */"],
  [pg, "CREATE TABLE t (a int) garbage"],
]) {
  test("reject " + sql, () =>
    assert.throws(() => parse(sql, target), SqlSyntaxError),
  );
}
test("unsupported versions", () =>
  assert.throws(() => parse("", { ...pg, version: "12" }), RangeError));

test("alter constraints and rename table", () => {
  const [add, drop, rename] = parse(
    "ALTER TABLE t ADD CONSTRAINT pair UNIQUE (a,b); ALTER TABLE t DROP CONSTRAINT IF EXISTS pair CASCADE; ALTER TABLE t RENAME TO u",
    pg,
  );
  assert.deepEqual(add.actions[0].constraint.columns, ["a", "b"]);
  assert.equal(drop.actions[0].behavior, "CASCADE");
  assert.deepEqual(rename.actions[0].to, ["u"]);
});
test("reports the first unsupported clause", () => {
  assert.throws(
    () => parse("CREATE TABLE t (\n  id INT UNKNOWN)", my),
    (error) =>
      error instanceof SqlSyntaxError &&
      error.position.line === 2 &&
      error.position.column === 10,
  );
});
test("mysql strings containing comment markers and delimiters", () => {
  const [table] = parse(
    "CREATE TABLE `t` (`a` VARCHAR(30) DEFAULT 'it''s /* ; */')",
    my,
  );
  assert.equal(table.columns[0].constraints[0].expression, "'it''s /* ; */'");
});
test("postgres virtual generated column and multidimensional array", () => {
  const [table] = parse(
    "CREATE TABLE t (a int[][], b int GENERATED ALWAYS AS (1 + 2) VIRTUAL)",
    pg,
  );
  assert.deepEqual(table.columns[0].dataType.dimensions, ["", ""]);
  assert.equal(table.columns[1].constraints[0].storage, "virtual");
});
