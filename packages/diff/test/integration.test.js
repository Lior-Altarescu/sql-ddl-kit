import test from "node:test";
import assert from "node:assert/strict";
import { compareSchemas, planMigration, previewDDL } from "../dist/analysis.js";
for (const dialect of ["mysql", "postgresql"]) {
  const target = { dialect };
  const before =
    "CREATE TABLE docs(id INT PRIMARY KEY,title VARCHAR(40)); CREATE INDEX by_title ON docs(title);";
  const after = before
    .replace("title VARCHAR", "label VARCHAR")
    .replace("(title)", "(label)");
  const renames = [
    { object: "column", table: ["docs"], from: "title", to: "label" },
  ];
  test(
    dialect + " explicit rename plans stay separate from suggestions",
    () => {
      const plan = planMigration(before, after, target);
      assert.ok(plan.changes.length > 0);
      assert.ok(plan.suggestions.length);
      const mapped = planMigration(before, after, target, { renames });
      assert.equal(mapped.summary.risk, "low");
      assert.deepEqual(
        mapped.changes.map((c) => [c.kind, c.risk.level]),
        [["rename", "low"]],
      );
      assert.equal(
        compareSchemas(before, after, target, { renames })[0].previousName[0],
        "title",
      );
      const sql = previewDDL(before, after, target, { renames });
      assert.match(sql, /RENAME COLUMN/);
      assert.equal(previewDDL(before + sql, after, target), "");
      const mixed = after.replace("40", "20");
      assert.equal(
        planMigration(before, mixed, target, { renames }).changes.length,
        2,
      );
      assert.match(previewDDL(before, mixed, target, { renames }), /RENAME/);
    },
  );
  test(dialect + " dependency ordering and replay", () => {
    assert.match(
      previewDDL("", before, target),
      /CREATE TABLE.*\nCREATE INDEX/,
    );
    assert.match(previewDDL(before, "", target), /^DROP TABLE/);
    assert.throws(
      () =>
        previewDDL(before, before.replace("TABLE", "TEMPORARY TABLE"), target),
      /manual review/,
    );
    assert.equal(
      previewDDL(before, before.replace("INT", "INTEGER"), target),
      "",
    );
  });
}
test("PostgreSQL nullability edits render with explicit review", () => {
  assert.match(
    previewDDL("CREATE TABLE t(x INT)", "CREATE TABLE t(x INT NOT NULL)", {
      dialect: "postgresql",
    }),
    /SET NOT NULL/,
  );
});
test("a newly created inline MySQL index is emitted only once", () => {
  const sql = previewDDL("", "CREATE TABLE t(id INT, INDEX i(id))", {
    dialect: "mysql",
  });
  assert.equal(sql.match(/INDEX/g).length, 1);
});
test("quoting ordinary references does not break partial index replay", () => {
  const target = { dialect: "postgresql" };
  const a = "CREATE TABLE sample(price INT);";
  const b = a + "CREATE INDEX ix ON sample(price) WHERE price>0;";
  const sql = previewDDL(a, b, target);
  assert.match(sql, /WHERE "price" > 0/);
  assert.deepEqual(compareSchemas(a + sql, b, target), []);
  const d =
    'CREATE TABLE sample("current_date" DATE, x DATE DEFAULT current_date)';
  assert.ok(
    compareSchemas(
      d,
      d.replace("DEFAULT current_date", 'DEFAULT "current_date"'),
      target,
    ).length,
  );
});
test("planning rejects unresolved foreign keys even with an override", () => {
  const target = { dialect: "postgresql" };
  const child = "CREATE TABLE child(pid INT REFERENCES parent(id));";
  for (const sql of [
    child,
    child + "CREATE TABLE parent(other INT PRIMARY KEY);",
  ]) {
    assert.throws(
      () => planMigration("", sql, target),
      /Unresolved foreign key/,
    );
    assert.throws(() => previewDDL("", sql, target), /Unresolved foreign key/);
  }
  const both = child + "CREATE TABLE parent(id INT PRIMARY KEY);";
  assert.match(previewDDL("", both, target), /^CREATE TABLE "parent"/);
});
test("sequence and domain defaults remain visible in previews", () => {
  const t = { dialect: "postgresql" };
  for (const type of ["serial", "positive_int"]) {
    const before =
      "CREATE DOMAIN positive_int AS INT NOT NULL; CREATE TABLE t(id INT);";
    const after = before + "ALTER TABLE t ADD COLUMN x " + type + ";";
    assert.ok(planMigration(before, after, t).changes.length);
    assert.match(previewDDL(before, after, t), /ADD COLUMN/);
  }
});
test("a named PostgreSQL default lost during rendering triggers the replay guard", () => {
  assert.throws(
    () =>
      previewDDL(
        "CREATE TABLE t(x INT)",
        "CREATE TABLE t(x INT CONSTRAINT df DEFAULT 1)",
        { dialect: "postgresql" },
      ),
    /Incomplete DDL/,
  );
});
test("temporary objects never resolve explicit renames against a permanent table", () => {
  const a = "CREATE TEMPORARY TABLE t(x INT);",
    target = { dialect: "mysql" };
  assert.throws(
    () =>
      previewDDL(a, a.replace(" t(", " u("), target, {
        renames: [{ object: "table", from: ["t"], to: ["u"] }],
      }),
    /Invalid table rename/,
  );
  assert.throws(
    () =>
      previewDDL(a, a.replace("x INT", "y INT"), target, {
        renames: [{ object: "column", table: ["t"], from: "x", to: "y" }],
      }),
    /Invalid column rename/,
  );
});
test("planning covers non-table objects and the table dependency graph", () => {
  const after =
    "CREATE SCHEMA app; CREATE TYPE app.mood AS ENUM ('low','high'); CREATE TABLE app.t (id INT,m app.mood); CREATE VIEW app.v AS SELECT id FROM app.t;";
  const target = { dialect: "postgresql" };
  const plan = planMigration("", after, target);
  assert.ok(plan.changes.length > 0);
  assert.deepEqual(
    plan.changes.map((c) => c.object),
    ["namespace", "enum", "table", "view"],
  );
  const sql = previewDDL("", after, target);
  assert.match(
    sql,
    /CREATE SCHEMA.*\nCREATE TYPE.*\nCREATE TABLE.*\nCREATE VIEW/,
  );
  assert.equal(previewDDL(sql, after, target), "");
});
