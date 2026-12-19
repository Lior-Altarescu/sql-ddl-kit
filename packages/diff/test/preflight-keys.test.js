import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSchemas } from "../dist/analysis.js";
import { keyChecks } from "../dist/preflight-keys.js";

const pg = { dialect: "postgresql", version: "19" };
const mysql = { dialect: "mysql", version: "26.10" };
const base =
  "CREATE TABLE parent(a INT,b INT, PRIMARY KEY(a,b)); CREATE TABLE child(x INT,y INT);";

function checks(target, statement, ddl = base) {
  const changes = compareSchemas(ddl, ddl + statement, target);
  assert.equal(changes.length, 1);
  return keyChecks(changes[0], target);
}

for (const target of [pg, mysql]) {
  test(
    target.dialect + " excludes partial NULLs from composite duplicate counts",
    () => {
      const unique = checks(
        target,
        "ALTER TABLE child ADD CONSTRAINT uq UNIQUE (x, y);",
      );
      assert.deepEqual(
        unique.map((c) => c.kind),
        ["duplicate-key"],
      );
      assert.match(unique[0].sql, /COUNT\(\*\) OVER \(PARTITION BY .x., .y.\)/);
      assert.match(unique[0].sql, /WHERE .x. IS NOT NULL AND .y. IS NOT NULL/);
      assert.deepEqual(
        checks(target, "CREATE UNIQUE INDEX uq ON child (x, y DESC);"),
        unique,
      );
    },
  );
}

for (const target of [pg, mysql]) {
  test(target.dialect + " primary keys also reject NULL in any column", () => {
    const primary = checks(target, "ALTER TABLE child ADD PRIMARY KEY (x,y);");
    assert.deepEqual(
      primary.map((c) => c.kind),
      ["null-key", "duplicate-key"],
    );
    assert.match(primary[0].sql, /WHERE .x. IS NULL OR .y. IS NULL$/);
  });
}

for (const target of [pg, mysql]) {
  test(
    target.dialect +
      " checks composite foreign keys by ordinal and skips partial NULLs",
    () => {
      const result = checks(
        target,
        "ALTER TABLE child ADD CONSTRAINT fk FOREIGN KEY (y,x) REFERENCES parent (a,b);",
      );
      assert.equal(result[0].kind, "foreign-key");
      assert.match(
        result[0].sql,
        /c\.(['"`])y\1 IS NOT NULL AND c\.\1x\1 IS NOT NULL AND NOT EXISTS/,
      );
      assert.match(
        result[0].sql,
        /p\.(['"`])a\1 = c\.\1y\1 AND p\.\1b\1 = c\.\1x\1/,
      );
    },
  );
}

test("manual review for keys without known equality or validation semantics", () => {
  for (const statement of [
    "CREATE UNIQUE INDEX uq ON child(x int4_ops);",
    "CREATE UNIQUE INDEX uq ON child USING hash (x);",
    "CREATE UNIQUE INDEX uq ON child(x) WITH (fillfactor=75);",
    "CREATE UNIQUE INDEX uq ON child ((x + 1));",
    "CREATE UNIQUE INDEX uq ON child(x) WHERE x>0;",
    "CREATE INDEX by_ratio ON child ((x / y));",
    "ALTER TABLE child ADD FOREIGN KEY(x,y) REFERENCES parent;",
    "ALTER TABLE child ADD FOREIGN KEY(x,y) REFERENCES parent (a,b) NOT VALID;",
    "ALTER TABLE child ADD CHECK(x > y);",
  ])
    assert.equal(checks(pg, statement), null, statement);
  assert.equal(
    checks(
      mysql,
      "CREATE UNIQUE INDEX uq ON child(x(3));",
      "CREATE TABLE child (x VARCHAR(8));",
    ),
    null,
  );
  assert.deepEqual(checks(pg, "CREATE INDEX i ON child(x);"), []);
});

test("quoted table and column names stay inside identifiers", () => {
  const pgKey = checks(
    pg,
    'ALTER TABLE "s"."c""h" ADD PRIMARY KEY ("x"";--");',
    'CREATE TABLE "s"."c""h"("x"";--" INT);',
  );
  assert.equal(
    pgKey[0].sql,
    'SELECT COUNT(*) AS incompatible_rows FROM "s"."c""h" WHERE "x"";--" IS NULL',
  );
  const mysqlKey = checks(
    mysql,
    "ALTER TABLE `c``h` ADD PRIMARY KEY (`x``;--`);",
    "CREATE TABLE `c``h`(`x``;--` INT);",
  );
  assert.equal(
    mysqlKey[0].sql,
    "SELECT COUNT(*) AS incompatible_rows FROM `c``h` WHERE `x``;--` IS NULL",
  );
});

test("specialized indexes cannot rely on ordinary key comparison", () => {
  const ddl = "CREATE TABLE t(x TEXT,g GEOMETRY NOT NULL);";
  assert.equal(checks(mysql, "CREATE FULLTEXT INDEX f ON t(x);", ddl), null);
  assert.equal(checks(mysql, "CREATE SPATIAL INDEX s ON t(g);", ddl), null);
  assert.equal(checks(pg, "CREATE INDEX odds ON child(x) WHERE y>0;"), null);
});
