import test from "node:test";
import assert from "node:assert/strict";
import { parse, buildSchema, generate } from "../dist/index.js";
test("MySQL replays options and repartitioning with the CREATE grammar", () => {
  const target = { dialect: "mysql" };
  const base =
    "CREATE TABLE t(id INT); ALTER TABLE t ENGINE=InnoDB, DEFAULT CHARACTER SET utf8mb4, COMMENT='a,b'; ALTER TABLE t PARTITION BY HASH(id) PARTITIONS 2;";
  const sql = generate(parse(base, target), target);
  const [t] = buildSchema(sql, target).tables;
  assert.equal(t.partitionBy.count, 2);
  assert.deepEqual(t.options, {
    ENGINE: "InnoDB",
    CHARSET: "utf8mb4",
    COMMENT: "'a,b'",
  });
  const remove = generate(
    parse("ALTER TABLE t REMOVE PARTITIONING;", target),
    target,
  );
  assert.equal(
    buildSchema(sql + remove, target).tables[0].partitionBy,
    undefined,
  );
  for (const option of [
    "DEFAULT ENGINE=abc",
    "COMMENT=word",
    "CHARSET=`x;y`",
    "ENGINE=",
    "PARTITION BY",
  ])
    assert.throws(() => parse("ALTER TABLE t " + option, target));
  assert.throws(() =>
    parse("ALTER TABLE t ENGINE=abc", { dialect: "postgresql" }),
  );
});

test("MySQL can remove partitioning in the same ALTER as a key replacement", () => {
  const target = { dialect: "mysql", version: "8.4" };
  const sql = generate(
    parse(
      "ALTER TABLE t DROP PRIMARY KEY, ADD PRIMARY KEY(i), DROP COLUMN k REMOVE PARTITIONING;",
      target,
    ),
    target,
  );
  assert.match(sql, /DROP COLUMN .* REMOVE PARTITIONING;/);
  const [t] = buildSchema(
    "CREATE TABLE t(i INT,k INT, PRIMARY KEY(i,k)) PARTITION BY HASH(k) PARTITIONS 2;" +
      sql,
    target,
  ).tables;
  assert.equal(t.partitionBy, undefined);
  assert.deepEqual(
    t.columns.map((c) => c.name),
    ["i"],
  );
});
