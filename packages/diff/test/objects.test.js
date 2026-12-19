import assert from "node:assert/strict";
import test from "node:test";
import { buildSchema, generate } from "sql-ddl-kit";
import { planObjects, comparisonBase } from "../dist/objects.js";
import { compareStructure } from "../dist/structure.js";
const pg = { dialect: "postgresql" },
  mysql = { dialect: "mysql" };
function objects(a, b, target = pg) {
  return planObjects(
    buildSchema(a, target),
    buildSchema(b, target),
    target,
    a,
    b,
  );
}
const sql = `
 CREATE SCHEMA app;
 CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA app VERSION '0.8.0' CASCADE;
 CREATE TYPE app.color AS ENUM ('red','blue');
 CREATE DOMAIN app.child AS APP."Base";
 CREATE DOMAIN app."Base" AS TEXT NOT NULL;
 CREATE VIEW app.v2 AS SELECT id FROM app.v;
 CREATE VIEW app.v AS SELECT id FROM app.t;
 CREATE TABLE app.t(id INT);
 CREATE SEQUENCE app.s START WITH 3;`;
test("additive dependencies precede tables while nested views follow them", () => {
  const { prefix, suffix, changes } = objects("", sql);
  assert.deepEqual(
    changes.map((c) => c.object),
    [
      "namespace",
      "extension",
      "enum",
      "sequence",
      "domain",
      "domain",
      "view",
      "view",
    ],
  );
  assert.ok(
    prefix.indexOf('"Base" AS TEXT') < prefix.indexOf('"child" AS APP'),
  );
  assert.ok(suffix.indexOf('"v" AS SELECT') < suffix.indexOf('"v2" AS SELECT'));
  assert.match(prefix, /SCHEMA "app" VERSION '0.8.0' CASCADE/);
  const after = buildSchema(sql, pg);
  const rendered = prefix + generate(after.tables, pg) + suffix;
  assert.deepEqual(objects(rendered, sql).changes, []);
  assert.deepEqual(
    compareStructure(comparisonBase(buildSchema("", pg), after), after).map(
      (c) => c.object,
    ),
    ["table"],
  );
  assert.deepEqual(
    objects("CREATE SCHEMA app;", "CREATE SCHEMA app;").changes,
    [],
  );
  assert.equal(
    objects("", "CREATE DATABASE app", mysql).prefix,
    "CREATE DATABASE `app`;",
  );
  assert.equal(
    objects("", "CREATE SCHEMA app; DROP SCHEMA app; CREATE SCHEMA x;").prefix,
    'CREATE SCHEMA "x";',
  );
});
test("preconfigured extension presence never invents SQL or hides version changes", () => {
  const target = { ...pg, extensions: ["vector"] };
  assert.equal(objects("", "", target).prefix, "");
  assert.equal(
    objects("", "CREATE EXTENSION IF NOT EXISTS vector", target).prefix,
    "",
  );
  assert.equal(
    objects("", "CREATE EXTENSION vector;CREATE EXTENSION IF NOT EXISTS vector")
      .prefix,
    'CREATE EXTENSION "vector";',
  );
  assert.throws(
    () => objects("DROP EXTENSION vector;", "", target),
    /Missing explicit/,
  );
  assert.throws(
    () => objects(sql, sql.replace("0.8.0", "0.8.1")),
    /Changing extension/,
  );
});
test("unsafe non-table object changes stop before rendering", () => {
  const view = "CREATE TABLE t(i INT); CREATE VIEW v AS SELECT i FROM t;";
  const cases = [
    [view, view.replace("SELECT i", "SELECT *"), /Altering view/],
    ["CREATE DATABASE app;", "", /Dropping namespaces/],
    ["CREATE EXTENSION IF NOT EXISTS vector;", "", /Dropping extensions/],
    ["CREATE SCHEMA app;", "CREATE DATABASE app;", /Namespace kind/],
    ["", "CREATE DATABASE test;", /CREATE DATABASE/],
    ["", "CREATE SEQUENCE seq OWNED BY t.i;", /ownership/],
    ["", "CREATE VIEW v AS SELECT id FROM missing", /Unresolved/],
    ["", view.replace("CREATE VIEW", "CREATE OR REPLACE VIEW"), /REPLACE/],
    [
      "",
      "CREATE VIEW u AS SELECT * FROM v; CREATE VIEW v AS SELECT * FROM u",
      /Cyclic/,
    ],
  ];
  for (const [a, b, reason] of cases)
    assert.throws(() => objects(a, b), reason);
});
test("change only a view predicate and remove dependent views outside-in", () => {
  const base = "CREATE TABLE t(id INT);",
    a =
      base +
      "CREATE VIEW v AS SELECT id FROM t WHERE id>0;CREATE VIEW nested AS SELECT id FROM v;",
    b = a.replace("id>0", "id>1");
  for (const target of [mysql, pg]) {
    const change = objects(a, b, target);
    assert.equal(change.afterTables[0].kind, "alter");
    assert.match(change.suffix, /CREATE OR REPLACE VIEW/);
    assert.deepEqual(objects(a + change.suffix, b, target).changes, []);
    const removal = objects(a, base, target);
    assert.deepEqual(
      removal.beforeTables.map((x) => x.name),
      [["nested"], ["v"]],
    );
    assert.deepEqual(objects(a + removal.prefix, base, target).changes, []);
  }
  assert.throws(() => objects(a, a.replace("FROM t", "FROM nested")), /Cyclic/);
  assert.throws(
    () => objects(a, a.replace("FROM t", "FROM u") + "CREATE TABLE u(id INT);"),
    /Altering view/,
  );
  assert.throws(
    () => objects(a, a.replace("SELECT id", "SELECT x")),
    /Altering view/,
  );
});
test("drops and unreferenced type replacements never silently discard a sequence", () => {
  const a =
    "CREATE DOMAIN positive AS INT CHECK(VALUE>0);CREATE TYPE mood AS ENUM('a','b');CREATE SEQUENCE s;";
  const b = a.replace("VALUE>0", "VALUE>1").replace("'b'", "'c'");
  const changed = objects(a, b);
  assert.deepEqual(
    changed.beforeTables.map((c) => [c.kind, c.object]),
    [
      ["alter", "enum"],
      ["alter", "domain"],
    ],
  );
  assert.deepEqual(objects(a + changed.prefix, b).changes, []);
  assert.doesNotMatch(changed.prefix, /SEQUENCE|CASCADE/);
  const drop = objects(a, "");
  assert.deepEqual(
    drop.afterTables.map((c) => c.object),
    ["domain", "enum", "sequence"],
  );
  assert.deepEqual(objects(a + drop.suffix, "").changes, []);
  assert.match(
    objects(a, a.replace("SEQUENCE s", "SEQUENCE s START WITH 10")).prefix,
    /ALTER SEQUENCE/,
  );
  assert.throws(() => objects("CREATE SEQUENCE s OWNED BY t.id", ""), /owned/);
  const table = "CREATE TABLE t(id INT DEFAULT nextval('s'));";
  assert.throws(() => objects(a + table, table), /referenced sequence/);
});
test("dependencies block type replacement and dangling columns", () => {
  const e = "CREATE TYPE app.mood AS ENUM ('a');",
    d = "CREATE DOMAIN app.score AS INT;",
    all = e + d;
  const table = "CREATE TABLE t(x app.mood[], y app.score);";
  assert.throws(
    () => objects(all + table, all.replace("INT", "BIGINT") + table),
    /referenced domain/,
  );
  assert.throws(
    () => objects(all + table, all.replace("'a'", "'b'") + table),
    /referenced enum/,
  );
  assert.throws(() => objects(all + table, table), /referenced domain/);
  assert.throws(() => objects(all + table, table + d), /referenced enum/);
  assert.throws(
    () => objects(e + "CREATE DOMAIN m AS mood;", "CREATE DOMAIN m AS mood;"),
    /referenced enum/,
  );
  assert.throws(
    () =>
      objects("CREATE TYPE mood AS ENUM ('a');", "CREATE TABLE t(x app.mood);"),
    /referenced enum/,
  );
  assert.equal(
    objects(e, "CREATE TABLE t(x other.mood);").afterTables[0].kind,
    "drop",
  );
});
test("type dependency checks follow casts and retained views guard base-column rewrites", () => {
  const decl = "CREATE TYPE color AS ENUM('red');";
  const t = "CREATE TABLE t(id INT, label TEXT DEFAULT 'red'::color::text);";
  assert.throws(() => objects(decl + t, t), /referenced enum/);
  for (const target of [mysql, pg]) {
    const table = "CREATE TABLE t(id INT);",
      view = "CREATE VIEW v AS SELECT * FROM t;";
    assert.throws(
      () =>
        objects(table + view, table.replace("INT", "BIGINT") + view, target),
      /retained view/,
    );
    const rename = table + view + "CREATE TABLE t2(id INT);";
    assert.throws(
      () =>
        objects(table + view, rename.replace("FROM t;", "FROM t2;"), target),
      /Altering view/,
    );
  }
});
test("preview reports type identity changes, view semantics and sequence removal", async () => {
  const { planMigration, previewDDL, compareSchemas } =
    await import("../dist/analysis.js");
  const a =
    "CREATE TYPE mood AS ENUM('ok');CREATE DOMAIN score AS INT;CREATE SEQUENCE s;CREATE TABLE t(id INT);CREATE VIEW v AS SELECT id FROM t WHERE id>0;";
  const b = a
    .replace("'ok'", "'ready'")
    .replace("AS INT;", "AS BIGINT;")
    .replace("CREATE SEQUENCE s;", "")
    .replace("id>0", "id>1");
  const plan = planMigration(a, b, pg);
  assert.ok(plan.changes.length > 0);
  assert.deepEqual(
    plan.changes.map((c) => [c.object, c.kind, c.risk.level]),
    [
      ["enum", "alter", "critical"],
      ["domain", "alter", "critical"],
      ["sequence", "drop", "critical"],
      ["view", "alter", "high"],
    ],
  );
  const sql = previewDDL(a, b, pg);
  assert.deepEqual(compareSchemas(a + sql, b, pg), []);
});

test("explicit views ignore unrelated table columns but protect predicate dependencies", async () => {
  const { previewDDL, compareSchemas } = await import("../dist/analysis.js");
  for (const target of [mysql, pg]) {
    const a =
      "CREATE TABLE t(id INT, visible INT);CREATE VIEW v AS SELECT t.id FROM t WHERE ABS(t.visible)>0;CREATE VIEW api AS SELECT id FROM v;";
    const b = a.replace("visible INT", "visible INT, note TEXT");
    const sql = previewDDL(a, b, target);
    assert.match(sql, /ADD COLUMN/);
    assert.deepEqual(compareSchemas(a + sql, b, target), []);
    assert.throws(
      () => objects(a, a.replace("visible INT", "visible BIGINT"), target),
      /retained view/,
    );
    assert.throws(
      () =>
        objects(
          a,
          a.replace(", visible INT", "").replace("t.visible", "id"),
          target,
        ),
      /retained view/,
    );
    assert.throws(
      () =>
        objects(
          "",
          a.replace("api AS SELECT id", "api AS SELECT visible"),
          target,
        ),
      /view column/,
    );
    assert.throws(
      () => objects("", a.replace("t.visible", "t.missing"), target),
      /view column/,
    );
    assert.throws(
      () => objects("", a.replace("t.visible", "wrong.visible"), target),
      /qualifier/,
    );
    assert.throws(
      () => objects("", a.replace("SELECT t.id", "SELECT id,t.id"), target),
      /duplicate/i,
    );
  }
});
test("compatible appended view outputs preserve dependencies and reject stale SELECT * expansions", async () => {
  const { previewDDL, compareSchemas } = await import("../dist/analysis.js");
  for (const target of [mysql, pg]) {
    const a =
      "CREATE TABLE t(id INT, label TEXT);CREATE VIEW v AS SELECT id FROM t;CREATE VIEW api AS SELECT id FROM v;";
    const b = a.replace("id FROM t", "id,label FROM t");
    const sql = previewDDL(a, b, target);
    assert.match(sql, /CREATE OR REPLACE VIEW/);
    assert.deepEqual(compareSchemas(a + sql, b, target), []);
    assert.throws(() => objects(b, a, target), /Altering view/);
    const star = a.replace("id FROM v", "* FROM v");
    assert.throws(
      () => objects(star, star.replace("id FROM t", "id,label FROM t"), target),
      /retained view/,
    );
    assert.throws(
      () => objects(star, star.replace("id INT", "id BIGINT"), target),
      /retained view/,
    );
    assert.throws(
      () => objects(a, a.replace("id FROM t", "label,id FROM t"), target),
      /Altering view/,
    );
  }
});

test("nested views validate qualified labels and distinguish case by dialect", () => {
  const schema =
    "CREATE TABLE data(id INT);CREATE VIEW v AS SELECT ID FROM data WHERE id>0;";
  assert.equal(objects("", schema, mysql).changes.length, 1);
  assert.throws(
    () => objects("", schema.replace("SELECT ID", 'SELECT "ID"'), pg),
    /view column/,
  );
  assert.throws(
    () =>
      objects(
        "",
        "CREATE TABLE t(a INT); CREATE TABLE v(a INT); CREATE VIEW v AS SELECT a FROM t;",
        pg,
      ),
    /Duplicate/,
  );
  assert.equal(
    objects(
      "",
      'CREATE TABLE t("current_date" DATE);CREATE VIEW v AS SELECT * FROM t WHERE "current_date" <= CURRENT_DATE;',
      pg,
    ).changes.length,
    1,
  );
});
test("equivalent PostgreSQL sequence declarations preserve the counter", () => {
  const seq =
    "CREATE SEQUENCE app.s AS BIGINT START WITH +003 CACHE 10 INCREMENT BY -2 NO CYCLE OWNED BY NONE;";
  const normalized =
    "create sequence app.s cache 10 as bigint increment -2 start 3 no cycle;";
  assert.deepEqual(objects(seq, normalized).changes, []);
  assert.match(objects("", seq).prefix, /CREATE SEQUENCE/);
  assert.match(objects(seq, "").suffix, /DROP SEQUENCE/);
  assert.match(
    objects(seq, normalized.replace("10", "11")).prefix,
    /CACHE 11/i,
  );
  assert.throws(
    () => objects("", "CREATE SEQUENCE s START 3 START 4;"),
    /Duplicate sequence/,
  );
  assert.throws(
    () => objects("", "CREATE SEQUENCE s CYCLE NO CYCLE;"),
    /Duplicate sequence/,
  );
  assert.throws(
    () => objects("", 'CREATE SEQUENCE s OWNED BY "none";'),
    /ownership/,
  );
});

test("a real column with a current_ prefix remains a view dependency", () => {
  const source =
    "CREATE TABLE t(id INT, current_balance INT);CREATE VIEW v AS SELECT id FROM t WHERE current_balance>0;";
  assert.throws(
    () =>
      objects(
        source,
        source.replace("current_balance INT", "current_balance BIGINT"),
      ),
    /retained view/,
  );
});
test("Explicit extension changes preserve version selection and restrict drops", async () => {
  const { diffSchemas } = await import("sql-ddl-kit-diff");
  const older = "CREATE EXTENSION pg_trgm VERSION '1.3';";
  const newer = "CREATE EXTENSION pg_trgm VERSION '1.4';";
  const implicit = "CREATE EXTENSION pg_trgm;";
  const update = diffSchemas(older, newer, pg);
  assert.equal(update.sql, "ALTER EXTENSION \"pg_trgm\" UPDATE TO '1.4';");
  assert.equal(update.risk.level, "critical");
  assert.equal(diffSchemas(older + update.sql, newer, pg).sql, "");
  assert.equal(
    diffSchemas(newer, implicit, pg).sql,
    'ALTER EXTENSION "pg_trgm" UPDATE;',
  );
  const drop = diffSchemas(
    "CREATE SCHEMA s; CREATE EXTENSION pg_trgm SCHEMA s;",
    "",
    pg,
  );
  assert.equal(
    drop.sql,
    'DROP EXTENSION "pg_trgm" RESTRICT;\nDROP SCHEMA "s" RESTRICT;',
  );
  assert.equal(drop.rollbackSQL, null);
  const configured = { ...pg, extensions: ["pg_trgm"] };
  assert.throws(
    () => diffSchemas("", "DROP EXTENSION pg_trgm;", configured),
    /Dropping extensions/,
  );
  assert.throws(
    () => diffSchemas("ALTER EXTENSION pg_trgm UPDATE;", "", configured),
    /Missing explicit/,
  );
  assert.throws(
    () => diffSchemas("CREATE EXTENSION pg_trgm CASCADE;", "", pg),
    /Dropping extensions/,
  );
  assert.throws(
    () => diffSchemas(implicit, "CREATE EXTENSION pg_trgm SCHEMA s;", pg),
    /Changing extension/,
  );
});
