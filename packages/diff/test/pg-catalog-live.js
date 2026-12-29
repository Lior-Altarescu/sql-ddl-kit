import assert from "node:assert/strict";
import {
  introspectPostgresCatalog,
  reviewPostgresCatalog,
  diffSchemas,
} from "../dist/index.js";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const db = connectSession(id, true),
  target = { dialect, version };
const capture = () =>
  introspectPostgresCatalog(db.query, target, "catalog_test");
const execute = db.execute;
try {
  await execute(
    "BEGIN; CREATE SCHEMA catalog_test; SET LOCAL search_path TO pg_catalog,catalog_test;",
  );
  await execute(`
 CREATE ROLE cat_reader;
 CREATE ROLE cat_other;
 GRANT USAGE ON SCHEMA catalog_test TO cat_reader;
 CREATE TYPE catalog_test.color AS ENUM ('red','blue');
 CREATE TYPE catalog_test.pair AS (x integer,y text);
 CREATE TYPE catalog_test.span AS RANGE (subtype = int4);
 CREATE DOMAIN catalog_test.positive AS integer CHECK(VALUE>0);
 CREATE EXTENSION hstore WITH SCHEMA catalog_test;
 CREATE TABLE catalog_test.nodes(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, label text, hue color, score positive);
 CREATE TABLE catalog_test.legacy(id SERIAL PRIMARY KEY);
 CREATE SEQUENCE catalog_test.extra AS bigint MAXVALUE 9223372036854775806;
 GRANT USAGE ON SEQUENCE extra TO cat_reader, cat_other;
 CREATE FUNCTION catalog_test.norm(i integer) RETURNS integer LANGUAGE sql RETURN i+1;
 CREATE FUNCTION catalog_test.norm(i text) RETURNS text LANGUAGE sql RETURN lower(i);
 CREATE PROCEDURE catalog_test.proc() LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
 CREATE FUNCTION catalog_test.stamp() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.label:=lower(NEW.label); RETURN NEW; END $$;
 CREATE TRIGGER stamp BEFORE INSERT ON nodes FOR EACH ROW EXECUTE FUNCTION stamp();
 ALTER TABLE nodes ENABLE ROW LEVEL SECURITY;
 CREATE POLICY visible ON nodes FOR SELECT TO cat_reader USING (score>1);
 CREATE INDEX by_label ON nodes(lower(label)) WHERE label <> '';
 GRANT SELECT(label) ON nodes TO cat_reader;
 ALTER DEFAULT PRIVILEGES IN SCHEMA catalog_test GRANT SELECT ON TABLES TO cat_reader;
 `);
  async function visible() {
    await execute("SET LOCAL ROLE cat_reader;");
    const rows = await db.query("SELECT label FROM nodes");
    await execute("RESET ROLE;");
    return rows;
  }
  const a = await capture();
  const kinds = new Set(a.objects.map((o) => o.kind));
  for (const kind of [
    "schema",
    "relation",
    "column",
    "index",
    "sequence",
    "extension",
    "range",
    "composite",
    "enum",
    "domain",
    "procedure",
    "function",
    "trigger",
    "policy",
    "defaultPrivileges",
  ])
    assert.ok(kinds.has(kind), kind);
  assert.equal(
    a.objects.filter((o) => o.kind === "function" && o.path[0] === "norm")
      .length,
    2,
  );
  await execute(
    "INSERT INTO nodes(label,score) VALUES ('Hello',2); SELECT nextval('extra');",
  );
  assert.deepEqual(await db.query("SELECT label FROM nodes"), [
    { label: "hello" },
  ]);
  assert.deepEqual(await visible(), [{ label: "hello" }]);
  await execute(
    "REVOKE USAGE ON SEQUENCE extra FROM cat_reader; GRANT USAGE ON SEQUENCE extra TO cat_reader;",
  );
  assert.ok(reviewPostgresCatalog(a, await capture(), target).identical);
  const seq =
    "CREATE SEQUENCE extra AS bigint MAXVALUE 9223372036854775806 CACHE 1;";
  const plan = diffSchemas(seq, seq.replace("CACHE 1", "CACHE 3"), target);
  assert.doesNotMatch(plan.sql, /RESTART|DROP/);
  await execute(plan.sql);
  assert.deepEqual(await db.query("SELECT nextval('extra') AS n"), [{ n: 2 }]);
  await execute(`
 ALTER SEQUENCE legacy_id_seq CACHE 5;
 ALTER TABLE nodes FORCE ROW LEVEL SECURITY;
 ALTER POLICY visible ON nodes TO PUBLIC USING (score>2);
 ALTER TABLE nodes DISABLE TRIGGER stamp;
 ALTER FUNCTION norm(integer) SECURITY DEFINER;
 ALTER FUNCTION norm(integer) SET search_path = pg_catalog;
 ALTER PROCEDURE proc() OWNER TO cat_reader;
 REVOKE SELECT(label) ON nodes FROM cat_reader;
 GRANT SELECT ON nodes TO cat_reader;

 ALTER DOMAIN positive SET NOT NULL;
 ALTER TYPE color ADD VALUE 'yellow';
 ALTER TYPE pair ADD ATTRIBUTE z bigint;
 DROP EXTENSION hstore;
 `);
  assert.deepEqual(await visible(), []);
  const b = await capture();
  const review = reviewPostgresCatalog(a, b, target);
  assert.equal(review.identical, false);
  assert.ok(review.tables.identical);
  const changed = new Set(
    review.changes.map((c) => (c.before ?? c.after).kind),
  );
  for (const k of [
    "policy",
    "trigger",
    "function",
    "procedure",
    "column",
    "relation",
    "sequence",
    "domain",
    "enum",
    "composite",
    "extension",
  ])
    assert.ok(changed.has(k), k);
  const serial = review.changes.find(
    (c) => c.after?.path[0] === "legacy_id_seq",
  );
  assert.equal(JSON.parse(serial.after.definition).cache, "5");
  assert.deepEqual(JSON.parse(serial.after.definition).ownedBy, [
    "catalog_test",
    "legacy",
    "id",
    "a",
  ]);
  const routine = review.changes.find((c) => c.after?.path[0] === "norm");
  assert.equal(JSON.parse(routine.after.definition).securityDefiner, true);
  assert.equal(
    JSON.parse(
      review.changes.find((c) => c.after?.path[0] === "extra").after.definition,
    ).max,
    "9223372036854775806",
  );
} finally {
  await execute("ROLLBACK;");
  await db.close();
}
