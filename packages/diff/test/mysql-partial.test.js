import { partitionCases } from "./mysql-partition-cases.js";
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
  const grouped = diffSchemas(source, desired, db).sql;
  assert.equal(diffSchemas(source + grouped, desired, db).sql, "");
  const { sql } = diffSchemas(source, desired, db, {
    combineCompatibleAlters: false,
  });
  assert.match(
    sql,
    /REMOVE PARTITIONING;.*DROP PRIMARY KEY.*ADD PRIMARY KEY.*DROP COLUMN `c`/s,
  );
  assert.equal(diffSchemas(source + sql, desired, db).sql, "");
});

const snapshot = (sql) => ({
  ...db,
  format: "sql-ddl-kit-diff/v1",
  schema: "sample",
  sql,
});
const opts = {
  structuredStatements: true,
  combineCompatibleAlters: true,
  mysqlAlterIndexes: true,
  ignoreColumnOrder: true,
};

test("snapshot resets converge while partial DDL retains explicit reset intent", () => {
  const base = "CREATE TABLE t(id INT PRIMARY KEY) ENGINE=InnoDB";
  const configured = base + " KEY_BLOCK_SIZE=8;";
  const reset = base + " KEY_BLOCK_SIZE=0;";
  const omitted = base + ";";
  for (const [a, b] of [
    [snapshot(configured), snapshot(omitted)],
    [snapshot(configured), reset],
    [omitted, reset],
  ]) {
    assert.equal(
      diffSchemas(a, b, db, opts).sql,
      "ALTER TABLE `t` KEY_BLOCK_SIZE=0;",
    );
  }
  for (const b of [snapshot(omitted), reset, snapshot(reset)]) {
    assert.equal(diffSchemas(snapshot(omitted), b, db, opts).sql, "");
  }
  const mixed = diffSchemas(
    snapshot(omitted),
    reset.replace("PRIMARY KEY", "PRIMARY KEY, c INT"),
    db,
    opts,
  );
  assert.match(mixed.sql, /ADD COLUMN/);
  assert.doesNotMatch(mixed.sql, /KEY_BLOCK_SIZE/);
  assert.throws(
    () => diffSchemas(snapshot(configured), omitted, db, opts),
    MigrationReviewError,
  );
});

test("MySQL checks foreign key types, signedness and effective collations", () => {
  const child = (type, tail = "") =>
    "CREATE TABLE child(ref " +
    type +
    ", FOREIGN KEY(ref) REFERENCES parent(id))" +
    tail +
    ";";
  const parent = (type, tail = "") =>
    "CREATE TABLE parent(id " + type + " PRIMARY KEY)" + tail + ";";
  for (const [a, b] of [
    [child("INT"), parent("VARCHAR(50)")],
    [child("INT"), parent("INT UNSIGNED")],
    [child("BIGINT"), parent("INT")],
    [
      child("VARCHAR(20) COLLATE utf8mb4_bin"),
      parent("VARCHAR(20) COLLATE utf8mb4_general_ci"),
    ],
    [
      child("VARCHAR(20)", " COLLATE=utf8mb4_bin"),
      parent("VARCHAR(20)", " COLLATE=utf8mb4_general_ci"),
    ],
  ]) {
    for (const [desired, referenceSchema] of [
      [a, b],
      [a, snapshot(b)],
      [b + a, undefined],
    ]) {
      assert.throws(
        () => diffSchemas("", desired, db, { ...opts, referenceSchema }),
        (e) =>
          e instanceof MigrationReviewError &&
          e.table === "child" &&
          /ref and id/.test(e.message),
      );
    }
  }
  const plan = diffSchemas("", child("VARCHAR(10) COLLATE utf8mb4_bin"), db, {
    ...opts,
    referenceSchema: parent("VARCHAR(50)", " COLLATE=utf8mb4_bin"),
  });
  assert.match(plan.sql, /CREATE TABLE `child`/);
  assert.doesNotMatch(plan.sql, /CREATE TABLE `parent`/);
});

test("incremental LIST additions require an unchanged partition prefix", () => {
  const a =
    "CREATE TABLE t(id INT PRIMARY KEY) PARTITION BY LIST(id) (PARTITION p0 VALUES IN (0));";
  const b = a.replace("));", "),PARTITION p1 VALUES IN (1));");
  const plan = diffSchemas(a, b, db, opts);
  assert.match(plan.sql, /ADD PARTITION/);
  assert.equal(diffSchemas(a + plan.sql, b, db, opts).sql, "");
  assert.match(
    diffSchemas(a, b.replace("p0", "changed"), db, opts).sql,
    /PARTITION BY LIST/,
  );
});

for (const [partition, type] of partitionCases) {
  test(
    "prepare column and primary key before " + partition.split(" ")[0],
    () => {
      const source =
        "CREATE TABLE t(id INT NOT NULL PRIMARY KEY) ENGINE=InnoDB;";
      const desired =
        "CREATE TABLE t(id INT NOT NULL,c " +
        type +
        ",PRIMARY KEY(id,c)) ENGINE=InnoDB PARTITION BY " +
        partition +
        ";";
      for (const options of [{}, opts]) {
        const plan = diffSchemas(source, desired, db, options);
        assert.match(
          plan.sql,
          /ADD COLUMN `c`[^;]+;\s*ALTER TABLE `t` DROP PRIMARY KEY, ADD PRIMARY KEY \(`id`, `c`\);\s*ALTER TABLE `t` PARTITION BY/,
        );
        assert.equal(plan.risk.changes.at(-1).object, "partition");
        assert.equal(
          diffSchemas(source + plan.sql, desired, db, options).sql,
          "",
        );
      }
    },
  );
}

test("partition expressions wait for their inputs even without a primary key", () => {
  const desired =
    "CREATE TABLE t(id INT,c DATE) PARTITION BY HASH(DAYOFWEEK(c)) PARTITIONS 2;";
  const added = diffSchemas("CREATE TABLE t(id INT);", desired, db);
  assert.match(
    added.sql,
    /ADD COLUMN `c` DATE;\s*ALTER TABLE `t` PARTITION BY HASH/,
  );
  const released = diffSchemas(
    "CREATE TABLE t(id INT,c DATE,UNIQUE KEY u(id));",
    desired,
    db,
  );
  assert.match(
    released.sql,
    /DROP INDEX `u` ON `t`;\s*ALTER TABLE `t` PARTITION BY HASH/,
  );
});

test("switching partition expressions releases the old layout before rekeying", () => {
  const source =
    "CREATE TABLE t(id INT NOT NULL,c INT NOT NULL, PRIMARY KEY(id,c)) PARTITION BY HASH(c) PARTITIONS 2;";
  const desired =
    "CREATE TABLE t(id INT NOT NULL,d DATE NOT NULL DEFAULT '2024-01-01',PRIMARY KEY(id,d)) PARTITION BY HASH(DAYOFWEEK(d)) PARTITIONS 2;";
  const plan = diffSchemas(source, desired, db, opts);
  assert.match(
    plan.sql,
    /REMOVE PARTITIONING;.*ADD COLUMN `d`.*DROP PRIMARY KEY, ADD PRIMARY KEY.*PARTITION BY HASH/s,
  );
  assert.equal(diffSchemas(source + plan.sql, desired, db, opts).sql, "");
});

test("reject missing partition inputs and incompatible keys before returning SQL", () => {
  for (const [body, extra] of [
    ["id INT PRIMARY KEY,c DATE", ""],
    ["id INT,c DATE,UNIQUE KEY u(id)", ""],
    ["id INT,c DATE", "CREATE UNIQUE INDEX u ON t(id);"],
    ["id INT", ""],
  ]) {
    const base = "CREATE TABLE t(" + body + ")";
    const desired =
      base + " PARTITION BY HASH(DAYOFWEEK(c)) PARTITIONS 2;" + extra;
    assert.throws(
      () => diffSchemas(base + ";" + extra, desired, db, opts),
      (e) =>
        e instanceof MigrationReviewError &&
        /partition (columns|key)/i.test(e.message),
    );
  }
});

test("external parents may have their own out-of-scope foreign keys", () => {
  const child =
    "CREATE TABLE child(id BIGINT PRIMARY KEY,parent_id BIGINT,FOREIGN KEY(parent_id) REFERENCES parent(id));";
  const referenceSchema =
    "CREATE TABLE parent(id BIGINT PRIMARY KEY, other_id BIGINT, FOREIGN KEY(other_id) REFERENCES other(id));";
  const options = { referenceSchema, mysqlOmittedTableOptions: "preserve" };
  const plan = diffSchemas("", child, db, options);
  assert.match(plan.sql, /CREATE TABLE `child`/);
  assert.doesNotMatch(plan.sql, /CREATE TABLE `parent`|other_id/);
  assert.equal(diffSchemas(plan.sql, child, db, options).identical, true);
});

test("LIST append on InnoDB keeps existing rows in their partitions", () => {
  const a =
    "CREATE TABLE t(i INT PRIMARY KEY) ENGINE=InnoDB PARTITION BY LIST(i) (PARTITION p0 VALUES IN (0));";
  const b = a.replace("));", "),PARTITION p1 VALUES IN (1));");
  const plan = diffSchemas(a, b, db, opts);
  assert.match(plan.sql, /ADD PARTITION/);
  assert.match(plan.risk.changes[0].reasons.join(" "), /Adding LIST/);
});

test("partition replay isolates changed tables and preserves subpartition keys", () => {
  const a =
    "CREATE TABLE t(i INT,j INT) PARTITION BY RANGE(i) SUBPARTITION BY HASH(j) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN (MAXVALUE));";
  const b = a
    .replace("j INT", "j INT,UNIQUE KEY uq(i,j)")
    .replace("SUBPARTITIONS 2", "SUBPARTITIONS 3");
  const other = "CREATE TABLE s(i INT);";
  const desired = b + "CREATE TABLE s(i INT,j INT); CREATE TABLE u(id INT);";
  const plan = diffSchemas(a + other, desired, db, opts);
  assert.match(plan.sql, /SUBPARTITIONS 3/);
  assert.doesNotMatch(plan.sql, /REMOVE PARTITIONING/);
  assert.equal(diffSchemas(a + other + plan.sql, desired, db, opts).sql, "");
});

test("changing HASH partition counts is not a partition rename", () => {
  const a = "CREATE TABLE t(i INT) PARTITION BY HASH(i) PARTITIONS 2;";
  const plan = diffSchemas(a, a.replace("2", "4"), db, opts);
  assert.match(plan.sql, /PARTITIONS 4/);
  assert.equal(plan.risk.changes[0].partitionNamesOnly, undefined);
});
