import assert from "node:assert/strict";
import test from "node:test";
import { compareSchemas, previewDDL } from "../dist/analysis.js";
const pg = { dialect: "postgresql", version: "18" },
  mysql = { dialect: "mysql", version: "9.7" };
const plan = (a, b, target) => previewDDL(a, b, target);

for (const target of [pg, mysql]) {
  test(
    target.dialect +
      " refuses to turn qualification drift into a table rebuild",
    () => {
      const a = "CREATE TABLE users(id INT);",
        b = "CREATE TABLE public.users(id INT);";
      assert.throws(() => plan(a, b, target), /qualification/);
      assert.throws(() => plan(b, a, target), /qualification/);
      assert.equal(
        plan(a, a + "CREATE TABLE app.logs(id int);", target).startsWith(
          "CREATE TABLE",
        ),
        true,
      );
    },
  );
  test(
    target.dialect +
      " qualified foreign keys use the correct same-named parent",
    () => {
      const a =
        "CREATE TABLE red.users(id INT); CREATE TABLE blue.users(id INT); CREATE TABLE blue.orders(u INT);";
      const b =
        a +
        "ALTER TABLE blue.orders ADD CONSTRAINT fk FOREIGN KEY(u) REFERENCES red.users(id);CREATE UNIQUE INDEX ux ON red.users(id); CREATE UNIQUE INDEX ux ON blue.users(id);";
      const ddl = plan(a, b, target);
      const idx = ddl
        .split("\n")
        .findIndex((s) => s.includes("red") && s.includes("INDEX"));
      assert.ok(
        idx >= 0 &&
          ddl.split("\n").findIndex((s) => s.includes("FOREIGN KEY")) > idx,
      );
    },
  );
}

test("PostgreSQL frees each schema-scoped relation name before reusing it", () => {
  const a =
    "CREATE TABLE a.src(x int); CREATE TABLE b.src(x int); CREATE INDEX occupied ON a.src(x);CREATE INDEX occupied ON b.src(x);";
  const b = a.replace(
    "CREATE INDEX occupied ON a.src(x);",
    "CREATE TABLE a.occupied(x int);",
  );
  assert.equal(
    plan(a, b, pg),
    'DROP INDEX "a"."occupied";\nCREATE TABLE "a"."occupied" ("x" int);',
  );
  assert.equal(
    plan(b, a, pg),
    'DROP TABLE "a"."occupied";\nCREATE INDEX "occupied" ON "a"."src" ("x");',
  );
  const next = "CREATE TABLE app.to_table(id int);";
  const old =
    "CREATE TABLE app.old(id int); CREATE INDEX to_table ON app.old(id);";
  assert.ok(plan(old, next, pg).startsWith('DROP TABLE "app"."old"'));
});

test("PostgreSQL rejects duplicate explicit relation names only within one namespace", () => {
  const base = "CREATE TABLE x.a(v INT);CREATE TABLE x.b(v INT);";
  for (const suffix of [
    "CREATE INDEX b ON x.a(v);",
    "CREATE INDEX ix ON x.a(v); CREATE INDEX ix ON x.b(v);",
    "ALTER TABLE x.a ADD CONSTRAINT b UNIQUE(v);",
    "ALTER TABLE x.b ADD CONSTRAINT a PRIMARY KEY(v);",
  ]) {
    assert.throws(() => plan("", base + suffix, pg), /collision/);
  }
  assert.equal(
    compareSchemas(
      "",
      base + "CREATE INDEX ix ON x.a(v); CREATE INDEX ix ON x.b(v);",
      mysql,
    ).length,
    4,
  );
  assert.equal(
    compareSchemas(
      "",
      'CREATE TABLE "a.b".c(v INT); CREATE TABLE a."b.c"(v INT);',
      pg,
    ).length,
    2,
  );
});

test("MySQL releases foreign keys and checks before recreating the same name", () => {
  const common =
    "CREATE TABLE app.p(id INT PRIMARY KEY);CREATE TABLE app.fresh(x INT, INDEX by_x(x));CREATE TABLE app.old(x INT, INDEX by_x(x));";
  for (const definition of [
    "FOREIGN KEY(x) REFERENCES app.p(id)",
    "CHECK(x>0)",
  ]) {
    const a =
      common + "ALTER TABLE app.old ADD CONSTRAINT k " + definition + ";";
    const b =
      common + "ALTER TABLE app.fresh ADD CONSTRAINT K " + definition + ";";
    assert.match(plan(a, b, mysql), /^ALTER TABLE `app`\.`old` DROP/);
    assert.throws(
      () => plan("", a + b.slice(common.length), mysql),
      /collision/,
    );
  }
});
test("inherited PostgreSQL unique keys do not claim a second explicit relation", () => {
  const ddl =
    "CREATE TABLE app.p(id int,CONSTRAINT idpk PRIMARY KEY(id)) PARTITION BY RANGE(id);CREATE TABLE app.child PARTITION OF app.p FOR VALUES FROM (1) TO (5);";
  assert.match(plan("", ddl, pg), /PARTITION OF/);
});
test("an inline key is removed with its column before a second table claims the name", () => {
  const a =
    "CREATE TABLE app.fresh(x int);CREATE TABLE app.old(x int,v int CONSTRAINT occupied UNIQUE);";
  const b =
    "CREATE TABLE app.fresh(x int,CONSTRAINT occupied UNIQUE(x));CREATE TABLE app.old(x int);";
  assert.match(plan(a, b, pg), /^ALTER TABLE "app"."old" DROP COLUMN/);
});
