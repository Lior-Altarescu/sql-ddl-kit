import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSchema, validateSchema, parse, generate } from "../dist/index.js";
import { constraintCases } from "./constraint-cases.js";
for (const dialect of ["mysql", "postgresql"])
  test(
    dialect + " constraints, index limits and foreign key compatibility",
    () => {
      const target = { dialect },
        { parent, cases } = constraintCases(dialect === "postgresql");
      for (const { sql, accept } of cases) {
        const r = validateSchema(parent + sql, target);
        assert.equal(r.valid, accept, sql + JSON.stringify(r.diagnostics));
      }
    },
  );
test("mysql prefix length survives named, inline and unique indexes", () => {
  const target = { dialect: "mysql" };
  const ddl =
    "CREATE TABLE t(x TEXT, y VARCHAR(50), UNIQUE (x(12)),INDEX i(y(4) DESC)); CREATE INDEX j ON t(x(32));";
  const output = generate(parse(ddl, target), target);
  assert.equal(generate(parse(output, target), target), output);
  assert.equal(validateSchema(output, target).valid, true);
  assert.match(output, /x`\(32\)/);
  for (const bad of [
    "(0)",
    "(1.2)",
    "(abc)",
    "(-1)",
    "(",
    "(9007199254740992)",
  ])
    assert.throws(() =>
      parse("CREATE TABLE t(x TEXT, INDEX(x" + bad + "))", target),
    );
});
test("index methods, generated keys and opaque extension compatibility", () => {
  const mysql = { dialect: "mysql" },
    pg = { dialect: "postgresql" };
  const check = (target, sql, code) =>
    assert.ok(
      validateSchema(sql, target).diagnostics.some((d) => d.code === code),
      sql,
    );
  check(
    mysql,
    "create table t(x int);create fulltext index i on t(x)",
    "INDEX_FULLTEXT_TYPE",
  );
  assert.equal(
    validateSchema(
      "create table t(x text, y varchar(5));create fulltext index i on t(x,y)",
      mysql,
    ).valid,
    true,
  );
  check(
    pg,
    "create table t(x jsonb);create unique index i on t using gin(x)",
    "INDEX_UNIQUE_METHOD",
  );
  assert.equal(
    validateSchema(
      "create table t(x integer);create unique index i on t using btree(x)",
      pg,
    ).valid,
    true,
  );
  check(
    { ...pg, extensions: ["citext"] },
    "create table p(x citext unique);create table t(y uuid references p(x))",
    "FK_TYPE_MISMATCH",
  );
});

test("MySQL 8.4 retains inline REFERENCES in SQL but ignores them in the schema", () => {
  const lts = { dialect: "mysql", version: "8.4" };
  const ddl = `
    CREATE TABLE p(id INT PRIMARY KEY);
    CREATE TABLE c(x INT REFERENCES p(id), y INT, FOREIGN KEY(y) REFERENCES p(id));
    ALTER TABLE c ADD COLUMN z INT REFERENCES p(id);`;
  assert.equal(generate(parse(ddl, lts), lts).match(/REFERENCES/g).length, 3);
  assert.deepEqual(
    buildSchema(ddl, lts).relationships.map((fk) => fk.columns),
    [["y"]],
  );
  assert.equal(
    buildSchema(ddl, { ...lts, version: "9.7" }).relationships.length,
    3,
  );
});
