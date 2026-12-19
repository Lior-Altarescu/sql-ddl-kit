import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";
const pg = { dialect: "postgresql", version: "18" };
test("Epoch conversions require units and use UTC even for shadowed functions", () => {
  const a = 'CREATE TABLE t ("date""time" bigint);',
    b = a.replace("bigint", "timestamp");
  assert.throws(() => diffSchemas(a, b, pg), /epochUnit/);
  for (const epochUnit of ["seconds", "milliseconds"]) {
    const { sql } = diffSchemas(a, b, pg, { epochUnit });
    assert.match(sql, /pg_catalog\.timezone\('UTC', pg_catalog\.to_timestamp/);
    assert.equal(sql.includes("/ 1000.0"), epochUnit === "milliseconds");
    assert.match(sql, /CAST\("date""time"/);
  }
});
test("Referenced enum additions keep existing labels in order", () => {
  const a = "CREATE TYPE mood AS ENUM ('a','c'); CREATE TABLE t(x mood);";
  const b = a.replace("'a','c'", "'a','b','c','d'");
  const { sql } = diffSchemas(a, b, pg);
  assert.match(sql, /ADD VALUE 'b' BEFORE 'c'/);
  assert.match(sql, /ADD VALUE 'd'/);
  assert.doesNotMatch(sql, /DROP/);
  assert.throws(
    () =>
      diffSchemas(a, b.replace("x mood", "x mood DEFAULT 'b'"), pg, {
        transaction: true,
      }),
    /Commit enum/,
  );
  assert.throws(
    () => diffSchemas(a, b.replace("'d'", "'c'"), pg),
    /Duplicate enum/,
  );
  const types = "CREATE TYPE \"A\" AS ENUM ('x'); CREATE TYPE b AS ENUM ('x');";
  const cast = diffSchemas(
    types + 'CREATE TABLE t(x "A");',
    types + "CREATE TABLE t(x b);",
    pg,
  );
  assert.match(cast.sql, /USING CAST\(CAST\("x" AS TEXT\) AS b\)/i);
});
test("Sequence ownership is detached and restored around table changes", () => {
  const a =
    "CREATE SEQUENCE s AS INT NO CYCLE; CREATE TABLE t(i INT); ALTER SEQUENCE s OWNED BY t.i;";
  const b =
    "CREATE SEQUENCE s AS INT CACHE 2; CREATE TABLE u(j INT); ALTER SEQUENCE s OWNED BY u.j;";
  const { sql } = diffSchemas(a, b.replace("CACHE 2", "NO CYCLE CACHE 2"), pg);
  assert.match(sql, /OWNED BY NONE[\s\S]*DROP TABLE[\s\S]*OWNED BY u.j/);
  assert.doesNotMatch(sql, /RESTART/);
  const c = 'CREATE SEQUENCE s OWNED BY "t"."i"; CREATE TABLE t(i INT);';
  assert.match(diffSchemas("", c, pg).sql, /ALTER SEQUENCE/);
  assert.match(
    diffSchemas("CREATE SCHEMA app;", "", pg).sql,
    /DROP SCHEMA "app" RESTRICT/,
  );
});
test("Create partitions with reusable local keys and retain child defaults", () => {
  const a =
    "CREATE TABLE t(i INT, x INT DEFAULT 1) PARTITION BY LIST(i); CREATE UNIQUE INDEX by_i ON t(i);";
  const b =
    "CREATE TABLE sub PARTITION OF t (PRIMARY KEY(i)) FOR VALUES IN (2);";
  const result = diffSchemas(a, a + b, pg);
  assert.match(result.sql, /LIKE "t".*INCLUDING GENERATED/);
  assert.match(result.sql, /ATTACH PARTITION/);
  assert.throws(
    () =>
      diffSchemas(
        a,
        a + b.replace("PRIMARY KEY", "x NOT NULL, PRIMARY KEY"),
        pg,
      ),
    /Mixed partition/,
  );
  const c = a + b.replace("PRIMARY KEY(i)", "x DEFAULT 9");
  assert.match(
    diffSchemas(c, c.replace("DEFAULT 1", "DEFAULT 3"), pg).sql,
    /ALTER TABLE "sub".*SET DEFAULT 9/,
  );
  assert.match(
    diffSchemas("", a + b, pg).sql,
    /CREATE TABLE "sub"[\s\S]*CREATE UNIQUE INDEX/,
  );
});
test("Local foreign keys are separate from inherited constraints", () => {
  const a =
    "CREATE TABLE p(id int primary key); CREATE TABLE t(i INT, CHECK(i>0)) PARTITION BY LIST(i);";
  const b =
    a +
    "CREATE TABLE sub PARTITION OF t (i NOT NULL) FOR VALUES IN (2); ALTER TABLE sub ADD CONSTRAINT local_fk FOREIGN KEY(i) REFERENCES p(id);";
  assert.match(
    diffSchemas(a, b, pg).sql,
    /ALTER TABLE "sub" ADD CONSTRAINT "local_fk"/,
  );
});
test("User-defined non-enums cannot be treated as enum label conversions", () => {
  const a =
    "CREATE DOMAIN amount AS INTEGER; CREATE DOMAIN quantity AS INTEGER; CREATE TABLE t(i amount);";
  assert.doesNotMatch(
    diffSchemas(a, a.replace("i amount", "i quantity"), pg).sql,
    /AS TEXT/,
  );
});
test("Advanced projections preserve typed literals", () => {
  const table =
    "CREATE TYPE e AS ENUM ('a','b'); CREATE TABLE t(id INT,category e);";
  const view = "CREATE VIEW v AS SELECT *, 'b'::e FROM t;";
  assert.match(diffSchemas(table, table + view, pg).sql, /SELECT \*, 'b'::e/);
});
test("Refuse a silently retained local NOT NULL on an inherited primary key", () => {
  const a =
    "CREATE TABLE p(i INT PRIMARY KEY) PARTITION BY LIST(i); CREATE TABLE c PARTITION OF p(i NOT NULL) FOR VALUES IN(1);";
  assert.equal(diffSchemas(a, a, pg).sql, "");
  assert.throws(
    () => diffSchemas(a, a.replace("(i NOT NULL)", ""), pg),
    /inherited PostgreSQL primary key/,
  );
});
test("Removing a partition drops the local override with it", () => {
  const parent = "CREATE TABLE p(i INT PRIMARY KEY) PARTITION BY LIST(i);";
  const child = "CREATE TABLE c PARTITION OF p(i NOT NULL) FOR VALUES IN(1);";
  assert.match(diffSchemas(parent + child, parent, pg).sql, /DROP TABLE "c"/);
});
