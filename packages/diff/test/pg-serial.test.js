import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
const target = { dialect: "postgresql", version: "18" };
function migrate(a, b, name = "id") {
  const schema = (type) => 'CREATE TABLE t("' + name + '" ' + type + ");";
  return diffSchemas(schema(a), schema(b), target, { transaction: true }).sql;
}
test("Transactional SERIAL acquires the lock before initializing from existing values", () => {
  const sql = migrate("INT NOT NULL", "SERIAL NOT NULL", "$serial$");
  assert.match(sql, /DO \$xserial\$/);
  assert.match(sql, /LOCK TABLE[\s\S]*CREATE SEQUENCE[\s\S]*pg_catalog.setval/);
  assert.doesNotMatch(sql, /TYPE SERIAL/i);
  assert.match(migrate("BIGINT", "BIGSERIAL"), /AS bigint OWNED BY/);
  assert.match(
    migrate("SMALLINT", "SERIAL"),
    /TYPE int;[\s\S]*AS int OWNED BY/,
  );
});
test("Transactional SERIAL removal verifies the owned sequence and default before dropping", () => {
  const sql = migrate("SERIAL", "TEXT");
  assert.match(
    sql,
    /pg_get_serial_sequence[\s\S]*pg_get_expr[\s\S]*DROP DEFAULT[\s\S]*DROP SEQUENCE %s RESTRICT[\s\S]*TYPE TEXT[\s\S]*DROP NOT NULL/,
  );
  assert.doesNotMatch(
    migrate("SERIAL NOT NULL", "INT NOT NULL"),
    /DROP NOT NULL/,
  );
  assert.doesNotMatch(
    migrate("SERIAL PRIMARY KEY", "INT PRIMARY KEY"),
    /DROP NOT NULL/,
  );
  for (const [a, b] of [
    ["SERIAL", "JSON"],
    ["SERIAL", "int DEFAULT 3"],
    ["SERIAL", "customtype"],
  ])
    assert.throws(() => migrate(a, b), /serial type/);
});
test("Apply a parent SERIAL change to inherited children exactly once", () => {
  const s =
    "CREATE TABLE t(id serial, tenant int) PARTITION BY LIST (tenant);CREATE TABLE c PARTITION OF t FOR VALUES IN (1);";
  const { sql } = diffSchemas(s, s.replace("serial", "text"), target, {
    transaction: true,
  });
  assert.equal(sql.match(/DROP SEQUENCE/g).length, 1);
});
test("A parent type change keeps child nullability overrides and rebinds a dependent CHECK", () => {
  const schema = (type, condition, left, right) =>
    "CREATE TABLE p(id int,v " +
    type +
    ",CONSTRAINT valid CHECK(" +
    condition +
    ")) PARTITION BY LIST(id);" +
    "CREATE TABLE c1 PARTITION OF p " +
    left +
    " FOR VALUES IN (1);" +
    "CREATE TABLE c2 PARTITION OF p " +
    right +
    " FOR VALUES IN (2);";
  const required = "(v NOT NULL)";
  const before = schema("int", "v>0", required, "");
  const after = schema("TEXT", "length(v)>0", "", required);
  const { sql } = diffSchemas(before, after, target);
  assert.match(
    sql,
    /DROP CONSTRAINT "valid"[\s\S]*ALTER COLUMN "v" TYPE TEXT[\s\S]*ADD CONSTRAINT "valid"/,
  );
  assert.match(sql, /ALTER TABLE "c1" ALTER COLUMN "v" DROP NOT NULL/);
  assert.match(sql, /ALTER TABLE "c2" ALTER COLUMN "v" SET NOT NULL/);
  assert.equal(sql.match(/TYPE TEXT/g).length, 1);
  const retained = diffSchemas(
    before,
    schema("TEXT", "length(v)>0", required, ""),
    target,
  );
  assert.doesNotMatch(retained.sql, /DROP NOT NULL/);
});
test("Retain SERIAL nullability across width changes, key changes and policy removal", () => {
  const source =
    "CREATE TABLE t(id int primary key); CREATE POLICY active ON t USING(id>0);";
  const desired = "CREATE TABLE t(id SMALLSERIAL);";
  const { sql, risk } = diffSchemas(source, desired, target, {
    transaction: true,
  });
  assert.match(sql, /TYPE smallint;[\s\S]*AS smallint OWNED BY/);
  assert.doesNotMatch(sql, /DROP NOT NULL/);
  assert.equal(sql.match(/^BEGIN;$/gm).length, 1);
  assert.equal(sql.match(/^COMMIT;$/gm).length, 1);
  assert.equal(
    risk.changes.find((c) => c.object === "column").table_rewrite,
    true,
  );
  assert.doesNotMatch(migrate("int not null", "smallserial"), /DROP NOT NULL/);
  assert.equal(migrate("SERIAL NOT NULL", "SERIAL"), "");
});
test("Unrelated explicit sequence default does not prevent release of a SERIAL name", () => {
  const desired =
    "CREATE SEQUENCE keep; CREATE TABLE new_table(id SERIAL, v INT DEFAULT nextval('keep'::regclass));";
  const { sql } = diffSchemas(
    "CREATE SEQUENCE new_table_id_seq;",
    desired,
    target,
  );
  assert.match(sql, /DROP SEQUENCE [\s\S]*CREATE TABLE/);
  assert.throws(
    () =>
      diffSchemas(
        "CREATE SEQUENCE new_table_id_seq;",
        desired.replace("'keep'", "'new_table_id_seq'"),
        target,
      ),
    /referenced sequence/,
  );
});
test("Only release a SERIAL name when schema and dependencies are unambiguous", () => {
  const prior = "CREATE SEQUENCE app.t_id_seq;";
  const desired = "CREATE TABLE app.t(id SERIAL PRIMARY KEY);";
  const bound =
    "CREATE TABLE client(v int DEFAULT nextval('t_id_seq'::regclass));";
  assert.throws(
    () => diffSchemas(prior + bound, desired, target),
    /referenced sequence/,
  );
  assert.throws(
    () =>
      diffSchemas(prior, desired + bound.replace("t_id_seq", "other"), target),
    /referenced sequence/,
  );
  assert.match(
    diffSchemas(prior, desired, target).sql,
    /DROP SEQUENCE [\s\S]*CREATE TABLE/,
  );
  assert.match(
    diffSchemas(prior, desired.replace("app.", "other."), target).sql,
    /CREATE TABLE [\s\S]*DROP SEQUENCE/,
  );
});
