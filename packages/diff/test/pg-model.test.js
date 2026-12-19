import test from "node:test";
import assert from "node:assert/strict";
import { DDLKit } from "sql-ddl-kit";
import { diff, diffSchemas } from "sql-ddl-kit-diff";
const config = { dialect: "postgresql", version: "18" };
const kit = new DDLKit(config).use(diff);
const table = "CREATE TABLE t(id int primary key);";
const fn =
  "CREATE FUNCTION f(x int) RETURNS int LANGUAGE sql AS $$ SELECT x + 1; $$;";
const inherit = "CREATE TABLE p(id int);CREATE TABLE c(name text) INHERITS(p);";
const ordinary = table + "CREATE VIEW v AS SELECT id FROM t;";
const extended = table + "CREATE VIEW v AS SELECT id,1 AS n FROM t;";
test("prepared PostgreSQL functions retain signatures and participate in mixed comparisons", () => {
  const sql = table + fn;
  const model = kit.buildSchema(sql);
  const [routine] = model.objects;
  assert.equal(routine.object, "function");
  assert.equal(routine.sql, fn);
  assert.deepEqual(routine.argumentTypes, ["integer"]);
  assert.ok(Object.isFrozen(routine.name));
  const expected = diffSchemas(table, sql, config);
  assert.deepEqual(kit.diff(kit.buildSchema(table), model), expected);
  assert.deepEqual(kit.diff(table, model), expected);
  assert.deepEqual(kit.diff(model, table), diffSchemas(sql, table, config));
  assert.ok(kit.diff(model, model).identical);
});
test("prepared simple and opaque views keep distinct representations across repeated comparisons", () => {
  const a = kit.buildSchema(ordinary),
    b = kit.buildSchema(extended);
  assert.equal(a.views.length, 1);
  assert.equal(b.objects[0].object, "view");
  assert.equal(b.views.length, 0);
  const previous = kit.diff(a, a);
  assert.deepEqual(kit.diff(a, b), diffSchemas(ordinary, extended, config));
  assert.deepEqual(kit.diff(a, a), previous);
  assert.deepEqual(
    kit.diff(ordinary, b),
    diffSchemas(ordinary, extended, config),
  );
});
test("inheritance edges stay attached through offline table planning", () => {
  const model = kit.buildSchema(inherit);
  const edge = model.objects.find((x) => x.object === "inheritance");
  assert.deepEqual(edge.name, ["p"]);
  assert.deepEqual(edge.table, ["c"]);
  assert.equal(kit.diff(model, model).identical, true);
  assert.deepEqual(kit.diff("", model), diffSchemas("", inherit, config));
  assert.throws(
    () => kit.diff(model, inherit.replace(" INHERITS(p)", "")),
    /inheritance/,
  );
});
test("ordinary view history remains valid even when its opaque projection is unsupported", () => {
  const history = ordinary + " DROP VIEW v; CREATE VIEW v AS SELECT id FROM t;";
  const model = kit.buildSchema(history);
  assert.equal(kit.diff(model, model).identical, true);
  assert.throws(() => kit.diff(model, extended), /manual review/);
});

test("seed rows must be explicitly excluded and never appear in the prepared metadata or the plan", () => {
  const raw = 'CREATE TABLE "T"(id int, s text);';
  const seeded = kit.buildSchema(
    raw + "INSERT INTO \"T\" VALUES (1,'secret'), (2,'other');",
  );
  assert.deepEqual(seeded.objects[0].table, ["T"]);
  assert.equal(seeded.objects[0].rowCount, 2);
  assert.doesNotMatch(JSON.stringify(seeded), /secret|other/);
  const opts = { ignoreSourceInserts: true };
  assert.throws(() => kit.diff(seeded, raw), /ignoreSourceInserts/);
  assert.throws(() => kit.diff(raw, seeded, opts), /source side/);
  assert.ok(kit.diff(seeded, raw, opts).identical);
  assert.ok(kit.diff(kit.buildSchema(raw), raw, opts).identical);
  assert.throws(
    () => kit.buildSchema(raw + 'INSERT INTO "T" SELECT 1,now();'),
    /literal/,
  );
  const extendedSeed = kit.buildSchema(
    table + fn + "INSERT INTO t VALUES (10);",
  );
  assert.deepEqual(
    extendedSeed.objects.map((d) => d.object),
    ["function", "seed"],
  );
  assert.ok(
    kit.diff(extendedSeed, kit.buildSchema(table + fn), opts).identical,
  );
  assert.equal(kit.validate(extendedSeed).valid, null);
});
test("public inherited columns remain distinct from the declared child layout", () => {
  const model = kit.buildSchema(inherit);
  const child = model.getTable("c");
  assert.deepEqual(
    child.columns.map((c) => c.name),
    ["id", "name"],
  );
  assert.ok(model.dependencyGraph.column("c", "id"));
  assert.ok(
    kit
      .diff("", model)
      .sql.includes('CREATE TABLE "c" ("name" text) INHERITS ("p")'),
  );
  assert.deepEqual(kit.validate(model).unvalidatedObjects, ["inheritance"]);
  assert.throws(
    () => kit.buildSchema("CREATE TABLE c(x int) INHERITS(absent)"),
    /parent/,
  );
});
