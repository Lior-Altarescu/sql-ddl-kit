import assert from "node:assert/strict";
import test from "node:test";
import { previewDDL, compareSchemas } from "../dist/analysis.js";
const mysql = { dialect: "mysql", version: "26.10" },
  pg = { dialect: "postgresql", version: "19" };
const review = { transaction: true };
const create = (cols) =>
  "CREATE TABLE t(" + cols + ") CHARSET=latin1 COLLATE=latin1_bin;";
test("MySQL encoding upgrade preserves text widths, indexes and explicit target defaults", () => {
  const src = create(
    "id INT PRIMARY KEY,v VARCHAR(100) NOT NULL UNIQUE,msg TEXT,payload BLOB",
  );
  const dst = src.replaceAll("latin1", "utf8mb4");
  assert.ok(previewDDL(src, dst, mysql).length > 0);
  assert.throws(
    () => previewDDL(src, dst, { ...mysql, sqlMode: "" }, review),
    /strict MySQL/,
  );
  assert.throws(
    () =>
      previewDDL(
        "SET sql_mode='';" + src,
        "SET sql_mode='';" + dst,
        mysql,
        review,
      ),
    /strict MySQL/,
  );
  const ddl = previewDDL(src, dst, mysql, review);
  assert.equal(
    ddl,
    "ALTER TABLE `t` CHARSET=utf8mb4, COLLATE=utf8mb4_bin, MODIFY COLUMN `v` VARCHAR(100) NOT NULL, MODIFY COLUMN `msg` TEXT;",
  );
  assert.deepEqual(compareSchemas(src + ddl, dst, mysql), []);
  assert.match(
    previewDDL(
      dst,
      dst.replace("utf8mb4_bin", "utf8mb4_0900_ai_ci"),
      mysql,
      review,
    ),
    /MODIFY COLUMN/,
  );
  assert.throws(() => previewDDL(dst, src, mysql, review), /character set/);
  assert.throws(
    () =>
      previewDDL(src, dst.replace("utf8mb4_bin", "latin1_bin"), mysql, review),
    /character set/,
  );
  assert.throws(
    () =>
      previewDDL(src, dst.replace(" COLLATE=utf8mb4_bin", ""), mysql, review),
    /character set/,
  );
  assert.throws(
    () => previewDDL(src, dst.replace("100", "200"), mysql, review),
    /simultaneous/,
  );
  for (const x of [
    create("id INT, v VARCHAR(30) CHARACTER SET ascii"),
    create("v ENUM('a','b')"),
    create("i INT, v INT GENERATED ALWAYS AS (i+1) STORED"),
    create("v INT").replace(";", " PARTITION BY HASH(v) PARTITIONS 2;"),
    create("id INT PRIMARY KEY") +
      "CREATE TABLE src(pid INT REFERENCES t(id));",
    "CREATE TABLE src(id INT PRIMARY KEY);" +
      create("pid INT, FOREIGN KEY(pid) REFERENCES src(id)"),
  ]) {
    assert.throws(
      () => previewDDL(x, x.replaceAll("latin1", "utf8mb4"), mysql, review),
      /encoding/,
    );
  }
});
test("PostgreSQL rebinds isolated sibling bounds with detach before attach", () => {
  const src =
    "CREATE TABLE p(id INT) PARTITION BY RANGE(id);CREATE TABLE a PARTITION OF p FOR VALUES FROM (1) TO (10);CREATE TABLE b PARTITION OF p FOR VALUES FROM (10) TO (20);";
  const dst = src.replaceAll("(10)", "(14)");
  assert.match(previewDDL(src, dst, pg, { transaction: true }), /DETACH/);
  assert.throws(() => previewDDL(src, dst, pg), /transactional/);
  const ddl = previewDDL(src, dst, pg, review);
  assert.match(
    ddl,
    /DETACH PARTITION "a";\n.*DETACH PARTITION "b";\n.*ATTACH PARTITION "a" FOR VALUES FROM \(1\) TO \(14\);\n.*ATTACH PARTITION "b"/,
  );
  assert.deepEqual(compareSchemas(src + ddl, dst, pg), []);
  for (const [a, b] of [
    [src, dst.replace("RANGE", "LIST")],
    [src, dst.replace("FROM (1) TO (14)", "IN (2)")],
    [src, dst.replace("INT", "INT, v TEXT")],
    [src, dst.replace("PARTITION OF p", "PARTITION OF z")],
    [
      src + "CREATE TABLE z(id INT REFERENCES p(id));",
      dst + "CREATE TABLE z(id INT REFERENCES p(id));",
    ],
  ]) {
    assert.throws(() => previewDDL(a, b, pg, review), /partition bounds/);
  }
});
