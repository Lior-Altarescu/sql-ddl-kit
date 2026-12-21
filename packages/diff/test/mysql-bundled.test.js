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

test("MySQL changes AUTO_INCREMENT and its supporting key atomically", () => {
  const target = { dialect: "mysql", version: "8.4" };
  const plain = "CREATE TABLE t(id INT,v INT)";
  for (const definition of [
    "id INT AUTO_INCREMENT PRIMARY KEY,v INT",
    "id INT AUTO_INCREMENT,v INT,PRIMARY KEY(id,v)",
    "id INT AUTO_INCREMENT,v INT,INDEX ix(id,v)",
    "id INT AUTO_INCREMENT,v INT,UNIQUE KEY ix(id)",
    "id INT,v INT,n INT AUTO_INCREMENT,PRIMARY KEY(n)",
  ]) {
    const keyed = "CREATE TABLE t(" + definition + ")";
    for (const [from, to] of [
      [plain, keyed],
      [keyed, plain],
    ]) {
      const { sql } = diffSchemas(from, to, target);
      assert.match(sql, /^ALTER TABLE [^;]+;$/);
      assert.equal(
        sql.match(/(?:MODIFY|DROP|ADD) COLUMN .(?:id|n)./g).length,
        1,
      );
    }
  }
  assert.throws(
    () =>
      diffSchemas(
        plain,
        "CREATE TABLE t(id INT AUTO_INCREMENT,v INT);CREATE INDEX ix ON t(id);",
        target,
      ),
    /standalone index/,
  );
});

test("MySQL retains checks and unrelated standalone indexes during key transitions", () => {
  const config = { dialect: "mysql", version: "8.4" };
  const source = "CREATE TABLE t(id INT,v INT)";
  const target =
    "CREATE TABLE t(id INT AUTO_INCREMENT PRIMARY KEY,v INT,CONSTRAINT ck_v CHECK(v>0)) ENGINE=InnoDB;CREATE INDEX ix ON t(v);";
  const { sql } = diffSchemas(source, target, config);
  assert.match(sql, /AUTO_INCREMENT, ADD PRIMARY KEY/);
  assert.match(sql, /CHECK/);
  assert.match(sql, /CREATE INDEX .ix./);
});

test("The only index on an unchanged MySQL AUTO_INCREMENT column can be swapped atomically", () => {
  const config = { dialect: "mysql", version: "8.4" };
  const source =
    "CREATE TABLE t(id INT AUTO_INCREMENT,v INT NOT NULL,PRIMARY KEY(id))";
  const target = source.replace("PRIMARY KEY(id)", "KEY ix(id)");
  assert.match(
    diffSchemas(source, target, config).sql,
    /DROP PRIMARY KEY, ADD INDEX .ix./,
  );
  assert.match(
    diffSchemas(target, source, config).sql,
    /ADD PRIMARY KEY \(`id`\), DROP INDEX `ix`/,
  );
  const reordered = diffSchemas(
    "CREATE TABLE t(id INT,v INT)",
    "CREATE TABLE t(v INT,id INT AUTO_INCREMENT PRIMARY KEY)",
    config,
  );
  assert.match(reordered.sql, /AUTO_INCREMENT, ADD PRIMARY KEY/);
  assert.match(reordered.sql, /AFTER .v./);
});
