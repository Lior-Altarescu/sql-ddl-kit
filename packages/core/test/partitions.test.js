import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parse,
  generate,
  validateSchema,
  SqlSyntaxError,
  buildSchema,
} from "../dist/index.js";
import {
  mysqlPartitions,
  postgresPartitions,
  rejectedPartitions,
} from "./partitions.js";

const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
function stable(sql, target) {
  const ast = parse(sql, target);
  const rendered = generate(ast, target);
  assert.equal(generate(parse(rendered, target), target), rendered);
  return ast;
}
for (const [target, sql] of [
  [pg, postgresPartitions],
  [mysql, mysqlPartitions],
]) {
  test(
    target.dialect +
      " partitioned table round trips, declared bounds and invalid partitions",
    () => {
      const [sales, , child] = stable(sql, target);
      assert.equal(sales.partitionBy.keys[0].name[0], "id");
      assert.equal(sales.partitionBy.strategy, "range");
      if (target === mysql) {
        assert.equal(sales.partitionBy.subpartition.keys[0].name[0], "region");
        assert.equal(
          sales.partitionBy.partitions[0].subpartitions[0].name,
          "low0",
        );
      } else {
        assert.equal(child.partitionOf.bound.from[0].text, "MINVALUE");
        assert.equal(
          buildSchema(sql, target).getTable("low1").columns.length,
          2,
        );
      }
      assert.equal(validateSchema(sql, target).valid, true);
      for (const bad of rejectedPartitions[target.dialect]) {
        try {
          assert.equal(validateSchema(sql + bad, target).valid, false, bad);
        } catch (e) {
          if (!(e instanceof SqlSyntaxError)) throw e;
        }
      }
    },
  );
}
test("invalid partition grammar fails at the source", () => {
  for (const body of [
    "LINEAR LIST(i)",
    "KEY(i+1)",
    "HASH(i,i)",
    "HASH(i) PARTITIONS 8193",
    "HASH(i) PARTITIONS",
    "RANGE COLUMNS(i,j) (PARTITION p VALUES LESS THAN (5))",
    "LIST COLUMNS(i,j) (PARTITION p VALUES IN(1,2))",
    "HASH(i) (PARTITION p STORAGE foo)",
    "HASH(i) (PARTITION p COMMENT=xyz)",
  ])
    assert.throws(
      () => parse("CREATE TABLE t(i int,j int) PARTITION BY " + body, mysql),
      SqlSyntaxError,
    );
  for (const b of [
    "FROM (1,2) TO (3)",
    "WITH (REMAINDER 0, REMAINDER 1)",
    "WITH (MODULUS 2, MODULUS 1)",
  ])
    assert.throws(
      () => parse("CREATE TABLE t PARTITION OF p FOR VALUES " + b, pg),
      SqlSyntaxError,
    );
});
test("partition options, expression keys, column renames and unknown parents", () => {
  const sql =
    "CREATE TABLE t(i INT NOT NULL UNIQUE) partition by key(i) partitions 1 (partition p storage engine InnoDB MAX_ROWS=500 MIN_ROWS=1 TABLESPACE ts)";
  const [t] = stable(sql, mysql);
  assert.equal(t.partitionBy.partitions[0].options.MAX_ROWS, "500");
  assert.equal(validateSchema(sql, mysql).valid, true);
  assert.equal(
    validateSchema(
      "create table t(i int not null unique) partition by key()",
      mysql,
    ).valid,
    true,
  );
  assert.equal(
    validateSchema(
      "create table t(i int primary key) partition by range ((i))",
      pg,
    ).valid,
    true,
  );
  assert.equal(
    validateSchema(
      'create table t(i text unique) partition by range (i collate "C")',
      pg,
    ).valid,
    true,
  );
  assert.equal(
    validateSchema(
      "create table t(i text unique) partition by range (lower(i))",
      pg,
    ).valid,
    false,
  );
  assert.equal(
    validateSchema("CREATE TABLE t PARTITION OF absent DEFAULT", pg).valid,
    null,
  );
  assert.equal(
    validateSchema(
      "CREATE TABLE t(i int, j int GENERATED ALWAYS AS (i+1) STORED) PARTITION BY HASH(j)",
      pg,
    ).valid,
    false,
  );
  assert.equal(
    validateSchema(
      "CREATE TABLE t(i int) PARTITION BY RANGE(i);CREATE TABLE p PARTITION OF t FOR VALUES FROM (-10) TO (0)",
      pg,
    ).valid,
    true,
  );
  assert.equal(
    validateSchema(
      "CREATE TABLE t(i int) PARTITION BY RANGE(i) SUBPARTITION BY HASH(i) SUBPARTITIONS 2 (PARTITION p VALUES LESS THAN (0) (SUBPARTITION s))",
      mysql,
    ).valid,
    false,
  );
  assert.equal(
    validateSchema(
      "CREATE TABLE t(i int PRIMARY KEY); CREATE TABLE t2(i int,foreign key(i) references t(i)) PARTITION BY HASH(i)",
      mysql,
    ).valid,
    false,
  );
  const db = buildSchema(
    "CREATE TABLE t(d date) PARTITION BY HASH(year(d)); ALTER TABLE t RENAME COLUMN d TO created",
    mysql,
  );
  assert.equal(db.getTable("t").partitionBy.keys[0].args[0].name[0], "created");
});
test("implicit subpartition counts and named unique indexes", () => {
  const sql =
    "CREATE TABLE t(i INT NOT NULL, UNIQUE KEY uq (i)) PARTITION BY RANGE(i) SUBPARTITION BY KEY(i) (PARTITION p0 VALUES LESS THAN(10) (SUBPARTITION s0, SUBPARTITION s1), PARTITION p1 VALUES LESS THAN(MAXVALUE) (SUBPARTITION s2,SUBPARTITION s3))";
  stable(sql, mysql);
  assert.equal(validateSchema(sql, mysql).valid, true);
});
test("MySQL SHOW CREATE TABLE partition guards preserve offsets and reject unrelated executable comments", () => {
  for (const guard of ["50100", "50500"]) {
    const sql =
      "CREATE TABLE t(i int) /*!" +
      guard +
      " PARTITION BY HASH(i) PARTITIONS 4 */;";
    const [table] = stable(sql, mysql);
    assert.equal(table.partitionBy.keys[0].start.offset, sql.indexOf("i)"));
  }
  for (const guard of [
    "/*!99999 PARTITION BY HASH(i) */",
    "/*!50100 PARTITION BY HASH(i)",
    "/*!50100 PARTITION BY HASH(i);DROP TABLE t */",
    "/*!50100 PARTITION BY HASH(i) # */",
    "/*!50100 PARTITION BY HASH(i) /*!50100 PARTITION BY HASH(i) */ */",
  ])
    assert.throws(
      () => parse("CREATE TABLE t(i int) " + guard, mysql),
      SqlSyntaxError,
    );
});
