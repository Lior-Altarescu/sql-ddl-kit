import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "sql-ddl-kit-diff";

const target = { dialect: "postgresql", version: "18" };
const diff = (a, b, options) => diffSchemas(a, b, target, options);
const table = "CREATE TABLE t (i int);";
const routine =
  'CREATE FUNCTION app."a"";hidden"(IN x int, text) RETURNS integer LANGUAGE sql RETURN x;';
const proc =
  "CREATE OR REPLACE PROCEDURE p() LANGUAGE plpgsql AS $proc$ BEGIN PERFORM 1; END; $proc$;";
const trigger =
  "CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION f();";
const policy = "CREATE POLICY pol ON t USING (i > 1);";
const rls =
  "ALTER TABLE t ENABLE ROW LEVEL SECURITY; ALTER TABLE t FORCE ROW LEVEL SECURITY;";
const view = "CREATE MATERIALIZED VIEW v AS SELECT i FROM t;";
const idx = "CREATE UNIQUE INDEX vi ON v(i);";
test("PostgreSQL overloaded routine identities and bodies remain intact", () => {
  const a = routine + proc;
  assert.equal(diff("", a).sql, routine + "\n" + proc);
  assert.equal(
    diff(a, "").sql,
    'DROP PROCEDURE "p"();\nDROP FUNCTION "app"."a"";hidden"(integer, text);',
  );
  const b = a
    .replace("RETURN x", "RETURN x+1")
    .replace("PERFORM 1", "PERFORM 2");
  const plan = diff(a, b);
  assert.match(plan.sql, /^CREATE OR REPLACE FUNCTION/);
  assert.equal(plan.risk.level, "high");
  assert.equal(plan.risk.changes[0].table_locks, null);
  assert.equal("lock_mode" in plan.risk.changes[0], false);
  assert.equal(plan.rollbackSQL, null);
  assert.deepEqual(plan.risk.changes[0].argumentTypes, ["integer", "text"]);
  assert.equal(diff(a, a).sql, "");
  assert.equal(diff(a, a, { transaction: true }).rollbackSQL, "");
  assert.equal(diff(a, a + table).rollbackSQL, null);
  assert.equal(diff(a + table, a).risk.level, "critical");
  assert.equal(
    diff(table + routine, table + routine.replace("int,", "int4,")).risk.changes
      .length,
    1,
  );
  assert.equal(diff(routine + table, "").sql.startsWith("DROP FUNCTION"), true);
});
test("PostgreSQL policy and trigger changes are scoped to tables and atomic", () => {
  const a = table + trigger + policy + rls;
  assert.equal(diff(table, a).risk.level, "critical");
  const drop = diff(a, table);
  assert.match(
    drop.sql,
    /^BEGIN;\nALTER TABLE "t" NO FORCE ROW LEVEL SECURITY;\nALTER TABLE "t" DISABLE ROW LEVEL SECURITY;\nDROP POLICY "pol" ON "t";\nDROP TRIGGER "tr" ON "t";\nCOMMIT;$/,
  );
  const b =
    table +
    "CREATE CONSTRAINT TRIGGER tr AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f();";
  assert.match(
    diff(table + trigger, b).sql,
    /DROP TRIGGER.*\nCREATE CONSTRAINT TRIGGER/,
  );
});
test("Materialized view indexes are restored in declaration order", () => {
  const a = table + view + idx;
  assert.equal(diff(a, a.replace("SELECT i", "select /*test*/  i")).sql, "");
  assert.match(
    diff(a, a + "ALTER TABLE t ADD COLUMN j int;").sql,
    /ADD COLUMN/,
  );
  const plan = diff(a, a.replace("SELECT i", "SELECT DISTINCT i"));
  assert.equal(plan.risk.level, "critical");
  assert.match(
    plan.sql,
    /DROP INDEX "vi";\nDROP MATERIALIZED VIEW "v";\nCREATE MATERIALIZED VIEW .*\nCREATE UNIQUE INDEX vi/,
  );
  assert.match(
    diff(a, a + "CREATE INDEX ti ON t(i);", { transaction: true }).rollbackSQL,
    /^BEGIN;/,
  );
  assert.equal(diff(table, table + view).risk.level, "high");
});
test("Object extraction fails closed on ambiguous identities and unsupported options", () => {
  for (const s of [
    'CREATE FUNCTION f("int")',
    "CREATE FUNCTION f(int,)",
    "CREATE FUNCTION f",
    "CREATE FUNCTION f()",
    "CREATE FUNCTION f() LANGUAGE sql",
    "CREATE FUNCTION f(OUT a integer)",
    "CREATE FUNCTION f(json[1])",
    "CREATE FUNCTION f(custom)",
    "CREATE FUNCTION f(1)",
    "CREATE TRIGGER 1",
    "CREATE TRIGGER tr",
    "CREATE TRIGGER tr ON t",
    "CREATE POLICY pol",
    "CREATE MATERIALIZED VIEW IF NOT EXISTS v AS SELECT 1;",
    view + "CREATE INDEX CONCURRENTLY x ON v(i);",
    proc + proc,
    "ALTER TABLE t DISABLE ROW LEVEL SECURITY;",
  ]) {
    assert.throws(() => diff("", s), /manual review/);
  }
  assert.throws(() => diff("", proc, { renames: [{}] }), /manual review/);
  assert.equal(
    diff("CREATE TABLE policy(i int);", "CREATE TABLE policy(i int);").sql,
    "",
  );
  const snapshot = {
    format: "sql-ddl-kit-diff/v1",
    ...target,
    schema: "public",
    sql: table,
  };
  assert.equal(diff(snapshot, table + proc).sql, proc);
});
test("Advanced view bodies preserve CTEs, check options and security options", () => {
  const plain = table + "CREATE VIEW x AS SELECT i FROM t;";
  const advanced =
    table +
    "CREATE VIEW x WITH (security_barrier=true) AS SELECT i FROM t WITH LOCAL CHECK OPTION;";
  const recursive =
    table + "CREATE VIEW x AS WITH RECURSIVE c AS (SELECT 1) SELECT * FROM c;";
  assert.match(diff(plain, advanced).sql, /CREATE OR REPLACE VIEW x WITH/);
  assert.equal(diff(advanced, advanced).sql, "");
  assert.match(diff(advanced, table).sql, /DROP VIEW "x"/);
  assert.match(
    diff(advanced, plain + "ALTER TABLE t ADD COLUMN j int;").sql,
    /DROP VIEW "x"/,
  );
  assert.match(
    diff(advanced, plain.replace("CREATE VIEW", "CREATE OR REPLACE VIEW")).sql,
    /CREATE OR REPLACE/,
  );
  assert.match(diff("", recursive).sql, /WITH RECURSIVE/);
  assert.match(
    diff("", table + "CREATE VIEW v AS SELECT count(*) AS n FROM t;").sql,
    /count/,
  );
  assert.throws(
    () => diff("", "CREATE VIEW v WITH (security_barrier=true) AS bad;"),
    /manual review/,
  );
  assert.equal(diff(plain, plain).sql, "");
  assert.equal(diff(table, table).sql, "");
  assert.equal(
    diffSchemas("", table, { dialect: "mysql", version: "9.7" }).risk.level,
    "low",
  );
});
test("Array and double precision routine argument types", () => {
  const fn =
    "CREATE FUNCTION public.fn(x text[], double precision) RETURNS integer LANGUAGE sql RETURN 1;";
  assert.equal(
    diff(fn, "").sql,
    'DROP FUNCTION "public"."fn"(text[], double precision);',
  );
});
test("PostgreSQL replica identity transitions preserve scope and avoid intermediate defaults", () => {
  const base = 'CREATE SCHEMA s; CREATE TABLE s."T"(i INT PRIMARY KEY);';
  const set = (mode) =>
    base + 'ALTER TABLE s."T" REPLICA IDENTITY ' + mode + ";";
  assert.match(
    diff(
      "",
      "CREATE TABLE replica(i int); ALTER TABLE replica ADD COLUMN j int;",
    ).sql,
    /replica/,
  );
  const a = set("FULL"),
    b = set("NOTHING");
  assert.equal(diff(base, set("DEFAULT")).sql, "");
  assert.equal(diff(set("DEFAULT"), base).sql, "");
  assert.equal(diff(a, a).sql, "");
  assert.equal(
    diff(a, b).sql,
    'BEGIN;\nALTER TABLE "s"."T" REPLICA IDENTITY NOTHING;\nCOMMIT;',
  );
  assert.match(diff(a, base).sql, /REPLICA IDENTITY DEFAULT/);
  const added = diff(base, a);
  assert.equal(added.risk.level, "critical");
  assert.equal(added.risk.changes[0].object, "replicaIdentity");
  assert.equal(added.risk.changes[0].table_rewrite, false);
  assert.equal(added.risk.changes[0].table_locks, "reads_and_writes_blocked");
  assert.equal("lock_mode" in added.risk.changes[0], false);
  assert.equal(diff(table + rls, table + rls + rls).sql, "");
  for (const invalid of [
    set("USING INDEX i"),
    set("FULL, ADD COLUMN j int"),
    "ALTER TABLE missing REPLICA IDENTITY DEFAULT;",
    "ALTER TABLE t REPLICA INVALID;",
  ])
    assert.throws(() => diff("", invalid), /manual review/);
});
