import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas, MigrationReviewError } from "../dist/index.js";

const db = { dialect: "mysql", version: "8.4" };
test("reference-only parents resolve foreign keys without entering the plan", () => {
  const child =
    "CREATE TABLE t(id INT PRIMARY KEY,c INT,FOREIGN KEY(c) REFERENCES p(id));";
  const parent = "CREATE TABLE p(id INT PRIMARY KEY);";
  const options = { referenceSchema: parent };
  for (const source of ["", "CREATE TABLE t(id INT PRIMARY KEY,c INT);"]) {
    const plan = diffSchemas(source, child, db, options);
    assert.match(plan.sql, /REFERENCES `p`/);
    assert.deepEqual(
      plan.risk.changes.map((c) => c.table),
      [["t"]],
    );
    assert.equal(diffSchemas(source + plan.sql, child, db, options).sql, "");
  }
  for (const referenceSchema of [
    undefined,
    "CREATE TABLE p(other INT);",
    "CREATE TABLE q(id INT);",
  ])
    assert.throws(
      () => diffSchemas("", child, db, { referenceSchema }),
      MigrationReviewError,
    );
  assert.throws(
    () => diffSchemas(parent, child, db, options),
    /Unresolved foreign key/,
  );
});

test("KEY_BLOCK_SIZE reset renders and replays", () => {
  const base = "CREATE TABLE t(id INT PRIMARY KEY) KEY_BLOCK_SIZE=";
  const plan = diffSchemas(base + "8;", base + "0;", db);
  assert.match(plan.sql, /KEY_BLOCK_SIZE=0/);
  assert.equal(diffSchemas(base + "8;" + plan.sql, base + "0;", db).sql, "");
});

test("remove partitioning before replacing the key and dropping its column", () => {
  const source =
    "CREATE TABLE t(id INT NOT NULL,c INT NOT NULL,PRIMARY KEY(id,c)) PARTITION BY HASH(c) PARTITIONS 2;";
  const desired = "CREATE TABLE t(id INT NOT NULL PRIMARY KEY);";
  const { sql } = diffSchemas(source, desired, db);
  assert.match(
    sql,
    /REMOVE PARTITIONING;.*DROP PRIMARY KEY.*ADD PRIMARY KEY.*DROP COLUMN `c`/s,
  );
  assert.equal(diffSchemas(source + sql, desired, db).sql, "");
});
