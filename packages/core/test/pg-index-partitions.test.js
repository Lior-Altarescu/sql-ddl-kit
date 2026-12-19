import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "sql-ddl-kit";
const pg = { dialect: "postgresql", version: "18" };
test("PostgreSQL index attachments resolve schema-qualified indexes and local keys", () => {
  const src =
    "CREATE SCHEMA a; CREATE TABLE a.p(i INT) PARTITION BY LIST(i); CREATE TABLE a.c PARTITION OF a.p FOR VALUES IN(1); CREATE UNIQUE INDEX px ON ONLY a.p(i); ALTER TABLE a.c ADD CONSTRAINT cx PRIMARY KEY(i);";
  const attach = "ALTER INDEX a.px ATTACH PARTITION a.cx;";
  const sql = generate(parse(src + attach, pg), pg);
  assert.match(sql, /ON ONLY "a"."p"/);
  assert.match(sql, /ATTACH PARTITION "a"."cx"/);
  assert.deepEqual(buildSchema(sql, pg).tables[1].constraints[0].attachedTo, [
    "a",
    "px",
  ]);
  assert.throws(
    () => buildSchema(src + attach + attach, pg),
    /Invalid partition/,
  );
  assert.throws(
    () => buildSchema(src + attach.replace("a.cx", "a.missing"), pg),
    /Unknown partition/,
  );
  assert.throws(
    () => buildSchema(src + attach.replace("a.cx", "a.px"), pg),
    /Invalid partition/,
  );
  assert.throws(() => parse(attach, { dialect: "mysql", version: "9.7" }));
});
test("dropping an ON ONLY parent removes attached indexes, retaining local ones", () => {
  const src =
    "CREATE SCHEMA a; CREATE TABLE a.other(i INT); CREATE TABLE p(i INT) PARTITION BY LIST(i); CREATE TABLE c PARTITION OF p FOR VALUES IN(1); CREATE INDEX px ON ONLY p(i); CREATE INDEX cx ON c(i); CREATE INDEX local ON c(i); ALTER INDEX px ATTACH PARTITION cx;";
  const schema = buildSchema(src + "DROP INDEX px;", pg);
  assert.deepEqual(
    schema.indexes.map((i) => i.name),
    [["local"]],
  );
  const unique =
    "CREATE TABLE p(i INT) PARTITION BY LIST(i);CREATE TABLE c PARTITION OF p FOR VALUES IN(1);ALTER TABLE ONLY p ADD CONSTRAINT pu UNIQUE(i);ALTER TABLE c ADD CONSTRAINT cu UNIQUE(i); ALTER INDEX pu ATTACH PARTITION cu;";
  assert.deepEqual(
    buildSchema(unique, pg).tables[1].constraints[0].attachedTo,
    ["pu"],
  );
});
