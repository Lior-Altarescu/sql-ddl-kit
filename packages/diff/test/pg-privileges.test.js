import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";

const pg = { dialect: "postgresql", version: "18" };
const table = "CREATE TABLE t(id INT);";
const grants = "GRANT SELECT, INSERT ON TABLE t TO reader;";
test("direct PostgreSQL privileges are additive and independently assessed", () => {
  const a = table + grants;
  const b = table + "GRANT INSERT ON t TO reader;GRANT SELECT ON t TO reader;";
  assert.equal(diffSchemas(a, b, pg).identical, true);
  const result = diffSchemas(
    a,
    table + "GRANT INSERT,UPDATE ON t TO reader;",
    pg,
  );
  assert.equal(result.risk.level, "critical");
  assert.equal(result.risk.changes[0].table_locks, null);
  assert.equal("lock_mode" in result.risk.changes[0], false);
  assert.deepEqual(
    result.risk.changes.map((c) => [c.kind, c.object, c.privilege, c.name]),
    [
      ["drop", "privilege", "SELECT", ["reader"]],
      ["add", "privilege", "UPDATE", ["reader"]],
    ],
  );
  assert.match(
    result.sql,
    /^BEGIN;[\s\S]*pg_get_userbyid[\s\S]*REVOKE SELECT ON TABLE "t" FROM "reader" RESTRICT;[\s\S]*GRANT UPDATE ON TABLE "t" TO "reader";\nCOMMIT;$/,
  );
  assert.equal(result.rollbackSQL, null);
  const special = diffSchemas(
    table + `GRANT MAINTAIN ON t TO "o'neil$privilege$";`,
    table,
    pg,
  );
  assert.match(special.sql, /DO \$xprivilege\$/);
  assert.match(special.sql, /o''neil/);
});
test("unsupported or ambiguous PostgreSQL privileges and persistence clauses fail closed", () => {
  for (const stmt of [
    "GRANT ALL ON t TO reader;",
    "GRANT SELECT (id) ON t TO reader;",
    "GRANT SELECT ON t FROM reader;",
    "GRANT SELECT ON t TO public;",
    'GRANT SELECT ON t TO "public";',
    "GRANT SELECT ON t TO reader WITH GRANT OPTION;",
    "GRANT SELECT ON missing TO reader;",
    "CREATE UNLOGGED TABLE second AS SELECT id FROM t;",
  ])
    assert.throws(() => diffSchemas(table, table + stmt, pg), /manual review/);
});
test("unlogged persistence changes are transactional and critical", () => {
  const temporary = "CREATE UNLOGGED TABLE t(id INT);";
  for (const [a, b, mode] of [
    [temporary, table, "LOGGED"],
    [table, temporary, "UNLOGGED"],
  ]) {
    const r = diffSchemas(a, b, pg);
    assert.equal(r.sql, `BEGIN;\nALTER TABLE "t" SET ${mode};\nCOMMIT;`);
    assert.equal(r.risk.changes[0].table_rewrite, true);
    assert.equal(r.risk.changes[0].table_locks, "reads_and_writes_blocked");
    assert.equal("lock_mode" in r.risk.changes[0], false);
    assert.equal(r.risk.level, "critical");
  }
});
test("unrelated table changes can accompany new enum labels in one transaction", () => {
  const a = "CREATE TYPE mood AS ENUM ('a');" + table;
  const b = a.replace("'a'", "'a','b'").replace("id INT", "id INT, label TEXT");
  const r = diffSchemas(a, b, pg, { transaction: true });
  assert.match(
    diffSchemas(a, b.replace("label TEXT", "label mood"), pg, {
      transaction: true,
    }).sql,
    /ADD VALUE/,
  );
  assert.match(r.sql, /ADD VALUE/);
  assert.throws(
    () =>
      diffSchemas(a, b.replace("label TEXT", "label mood DEFAULT 'b'"), pg, {
        transaction: true,
      }),
    /Commit enum/,
  );
});
test("recreating a view also restores its unchanged trigger", () => {
  const view = "CREATE VIEW v AS SELECT id FROM t;";
  const trigger =
    "CREATE TRIGGER tr INSTEAD OF INSERT ON v FOR EACH ROW EXECUTE FUNCTION f();";
  const fn =
    "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;";
  const a = table + fn + view + trigger;
  const b = a.replace("SELECT id", "SELECT id AS n");
  const r = diffSchemas(a, b, pg, {
    transaction: true,
    recreateViews: [["v"]],
  });
  assert.match(
    r.sql,
    /DROP TRIGGER[\s\S]*DROP VIEW[\s\S]*CREATE VIEW[\s\S]*CREATE TRIGGER/,
  );
});
