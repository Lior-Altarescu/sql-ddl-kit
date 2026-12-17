import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, generate, buildSchema, validateSchema } from "../dist/index.js";
const pg = { dialect: "postgresql" };
test("PostgreSQL ALTER TABLE ONLY survives regeneration and replay", () => {
  const sql =
    "CREATE TABLE p(id int primary key); CREATE TABLE c(pid int); ALTER TABLE IF EXISTS ONLY c ADD CONSTRAINT rel FOREIGN KEY(pid) REFERENCES p(id);";
  const ast = parse(sql, pg);
  assert.equal(ast[2].only, true);
  assert.equal(parse(generate(ast, pg), pg)[2].only, true);
  assert.equal(buildSchema(sql, pg).relationships[0].name, "rel");
  assert.equal(
    parse('ALTER TABLE "only" ADD COLUMN x int', pg)[0].only,
    undefined,
  );
});
test("Index ownership survives search path changes", () => {
  const sql =
    "CREATE TABLE t(id int); CREATE UNIQUE INDEX ix ON t(id); CREATE SCHEMA alt; SET search_path TO alt; CREATE TABLE t(id int); CREATE INDEX ix ON t(id);";
  assert.equal(validateSchema(sql, pg).valid, true);
});
test("Explicit indexes can be reused after renames, drops and table recreation", () => {
  const target = { dialect: "mysql" };
  const sql =
    "CREATE TABLE t(id int); CREATE INDEX ix ON t(id); ALTER TABLE t RENAME INDEX ix TO iy; CREATE INDEX ix ON t(id); RENAME TABLE t TO u; DROP INDEX ix ON u; CREATE INDEX ix ON u(id); DROP TABLE u; CREATE TABLE u(id int); CREATE INDEX ix ON u(id);";
  assert.equal(buildSchema(sql, target).indexes.length, 1);
  assert.throws(
    () => buildSchema(sql + "CREATE INDEX ix ON u(id);", target),
    /Duplicate index/,
  );
});
