import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema } from "sql-ddl-kit";
import {
  describeChange as assessRisk,
  planRenames,
  suggestRenames,
} from "../dist/safety.js";

for (const dialect of ["mysql", "postgresql"]) {
  const target = { dialect };
  const schema = (sql) => buildSchema(sql, target);
  test(
    dialect +
      " qualified table and column renames quote identifiers, preserve references and leave inputs intact",
    () => {
      const source =
        "CREATE TABLE app.docs(id INT PRIMARY KEY, title VARCHAR(24)); CREATE INDEX by_title ON app.docs(title);";
      const before = schema(source),
        after = schema(
          source
            .replaceAll("app.docs", "app.reports")
            .replaceAll("(title)", "(heading)")
            .replace("title VARCHAR", "heading VARCHAR"),
        );
      const result = planRenames(before, after, target, [
        {
          object: "column",
          table: ["app", "docs"],
          from: "title",
          to: "heading",
        },
        { object: "table", from: ["app", "docs"], to: ["app", "reports"] },
      ]);
      assert.deepEqual(
        result.changes.map((c) => [c.kind, c.previousName]),
        [
          ["rename", ["app", "docs"]],
          ["rename", ["title"]],
        ],
      );
      assert.equal(
        result.sql.split("\n")[0],
        dialect === "mysql"
          ? "ALTER TABLE `app`.`docs` RENAME TO `app`.`reports`;"
          : 'ALTER TABLE "app"."docs" RENAME TO "reports";',
      );
      assert.equal(before.tables[0].columns[1].name, "title");
      const model = schema(source + result.sql);
      assert.deepEqual(model.tables[0].name, after.tables[0].name);
      assert.equal(model.indexes[0].columns[0].name, "heading");
      assert.deepEqual(model.indexes[0].table, ["app", "reports"]);
    },
  );
  test(
    dialect + " rejects stale, cross-schema and conflicting rename mappings",
    () => {
      const old = schema(
        "CREATE TABLE a(x INT, y INT); CREATE TABLE b(x INT);",
      );
      const next = schema(
        "CREATE TABLE c(x INT); CREATE TABLE d(x INT); CREATE TABLE app.e(x INT);",
      );
      const table = (from, to) => ({
        object: "table",
        from: [from],
        to: to.split("."),
      });
      const col = (from, to) => ({ object: "column", table: ["a"], from, to });
      const moved = schema("CREATE TABLE a(u INT,v INT);");
      const plan = (dest, ...mappings) =>
        planRenames(old, dest, target, mappings);
      for (const mapping of [
        table("missing", "c"),
        table("a", "missing"),
        table("a", "app.e"),
        col("x", "u"),
        { object: "index" },
      ])
        assert.throws(() => plan(next, mapping), /Invalid/);
      assert.throws(
        () => plan(next, table("a", "c"), table("b", "c")),
        /Ambiguous/,
      );
      assert.throws(
        () => plan(next, table("a", "c"), table("a", "d")),
        /Ambiguous/,
      );
      assert.throws(
        () => plan(moved, col("x", "u"), col("y", "u")),
        /Ambiguous/,
      );
      assert.throws(() => plan(moved, col("z", "u")), /Invalid/);
      assert.throws(() => plan(moved, col("x", "z")), /Invalid/);
      assert.throws(() => plan(old, table("a", "b")), /Invalid/);
      assert.throws(
        () => plan(schema("CREATE TABLE a(x INT,v INT);"), col("x", "v")),
        /Invalid/,
      );
      assert.throws(
        () => plan(schema("CREATE TABLE a(y INT,v INT);"), col("x", "y")),
        /Invalid/,
      );
      assert.throws(
        () => plan(old, { ...col("x", "y"), table: ["missing"] }),
        /Invalid/,
      );
      assert.throws(
        () =>
          plan(
            schema("CREATE TABLE a(x INT); CREATE TABLE c(x INT);"),
            table("a", "c"),
          ),
        /Invalid/,
      );
      const caseOnly = () =>
        plan(
          schema(
            "CREATE TABLE a(" + (dialect === "mysql" ? "X" : '"X"') + " INT);",
          ),
          col("x", "X"),
        );
      if (dialect === "mysql") assert.throws(caseOnly, /Invalid/);
      else assert.match(caseOnly().sql, /TO "X"/);
    },
  );
  test(
    dialect +
      " shape similarity is advisory, namespace scoped, and flags both directions of ambiguity",
    () => {
      const before = schema(
        "CREATE TABLE old_docs(id INT, x INT); CREATE TABLE t(id INT,a INT,b INT,c CHAR(3));",
      );
      const after = schema(
        "CREATE TABLE docs(id INT,x INT,z INT); CREATE TABLE other(id INT); CREATE TABLE app.old_docs(id INT,x INT); CREATE TABLE t(id INT,d INT NOT NULL,e INT,f CHAR(3));",
      );
      const suggestions = suggestRenames(before, after);
      assert.deepEqual(
        suggestions.find((c) => c.object === "table"),
        {
          object: "table",
          from: ["old_docs"],
          to: ["docs"],
          score: 0.8,
          ambiguous: false,
        },
      );
      assert.equal(suggestions.length, 6);
      assert.deepEqual(
        suggestions.map((c) => c.score),
        [1, 1, 1, 0.8, 0.8, 0.8],
      );
      assert.equal(suggestions.filter((c) => c.ambiguous).length, 4);
      const many = suggestRenames(
        before,
        schema("CREATE TABLE t(id INT,d INT);"),
      );
      assert.ok(many.length === 2 && many.every((c) => c.ambiguous));
      assert.deepEqual(planRenames(before, after, target, []), {
        sql: "",
        changes: [],
      });
    },
  );
}

test("suggestions preserve case-sensitive custom type names", () => {
  const model = (sql) =>
    buildSchema(
      "CREATE TYPE \"A\" AS ENUM ('a'); CREATE TYPE \"a\" AS ENUM ('a');" + sql,
      { dialect: "postgresql" },
    );
  assert.deepEqual(
    suggestRenames(
      model('CREATE TABLE t(a "A");'),
      model('CREATE TABLE t(b "a");'),
    ),
    [],
  );
});

test("risk descriptions cover destructive, data-dependent and unsupported changes", () => {
  const base = { table: ["t"] };
  const check = (object, kind, risk, before, after) => {
    const result = assessRisk({ ...base, object, kind, before, after });
    assert.equal(result.risk, risk);
    assert.ok(result.reason.length > 0);
  };
  check("table", "rename", "operational");
  check("table", "drop", "destructive");
  check("table", "add", "low");
  check("table", "alter", "data-dependent");
  check("columnOrder", "alter", "operational");
  check("constraint", "add", "data-dependent");
  check("partition", "alter", "destructive");
  check("option", "alter", "data-dependent");
  check("index", "drop", "operational", { unique: false });
  check("index", "add", "operational", undefined, { unique: false });
  check("index", "add", "data-dependent", undefined, { unique: true });
  check("column", "drop", "destructive");
  const col = (n, ...kinds) => ({
    name: "c",
    dataType: { name: "varchar", builtIn: true, arguments: [String(n)] },
    constraints: kinds.map((kind) => ({ kind })),
  });
  check("column", "add", "low", undefined, col(20, "Null"));
  check("column", "add", "data-dependent", undefined, col(20, "NotNull"));
  check("column", "alter", "destructive", col(20), col(10));
  check("column", "alter", "low", col(20), col(40));
  check("column", "alter", "data-dependent", col(20), col(40, "NotNull"));
  check("column", "alter", "data-dependent", col(20), col(20, "NotNull"));
  check("column", "alter", "data-dependent", col(20), {
    dataType: { name: "char", builtIn: true },
  });
  check("column", "alter", "data-dependent", col(20), {
    dataType: { builtIn: false },
  });
  check(
    "column",
    "alter",
    "data-dependent",
    { dataType: { builtIn: false } },
    col(20),
  );
  check(
    "column",
    "alter",
    "data-dependent",
    { dataType: { name: "int", builtIn: true, modifiers: [] } },
    { dataType: { name: "int", builtIn: true, modifiers: [] } },
  );
});

test("integer range and decimal precision loss remain destructive even with larger display widths", () => {
  const column = (spec, dialect) =>
    buildSchema("CREATE TABLE t(v " + spec + ");", { dialect }).tables[0]
      .columns[0];
  for (const [dialect, a, b, risk] of [
    ["mysql", "INT", "BIGINT UNSIGNED", "destructive"],
    ["mysql", "INT UNSIGNED", "INT", "destructive"],
    ["mysql", "INT UNSIGNED", "BIGINT", "data-dependent"],
    ["mysql", "INT", "INT UNSIGNED", "destructive"],
    ["mysql", "INT UNSIGNED", "INT UNSIGNED NOT NULL", "data-dependent"],
    ["mysql", "INT", "INT NOT NULL", "data-dependent"],
    ["mysql", "BIGINT", "INT", "destructive"],
    ["mysql", "INT", "VARCHAR(25)", "data-dependent"],
    ["mysql", "DECIMAL(12,3)", "DECIMAL(14,2)", "destructive"],
    ["mysql", "DECIMAL(12,3)", "DECIMAL(12,4)", "destructive"],
    ["mysql", "DECIMAL(12)", "DECIMAL(16)", "data-dependent"],
    ["postgresql", "NUMERIC", "NUMERIC(5)", "destructive"],
    ["postgresql", "NUMERIC(10)", "NUMERIC", "data-dependent"],
    ["postgresql", "NUMERIC(10)", "TEXT", "data-dependent"],
    ["postgresql", "VARCHAR", "VARCHAR(10)", "destructive"],
  ]) {
    const result = assessRisk({
      kind: "alter",
      object: "column",
      table: ["t"],
      before: column(a, dialect),
      after: column(b, dialect),
    });
    assert.equal(result.risk, risk, a + " to " + b);
  }
  assert.equal(
    assessRisk({
      kind: "alter",
      object: "index",
      table: ["t"],
      before: { unique: true },
      after: { unique: false },
    }).risk,
    "data-dependent",
  );
});
