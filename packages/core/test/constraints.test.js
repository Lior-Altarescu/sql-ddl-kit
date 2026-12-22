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

test("MySQL 8.4 primary parts survive regeneration and column renames", () => {
  const target = { dialect: "mysql", version: "8.4" };
  const sql = "CREATE TABLE t(i INT,v VARCHAR(20),PRIMARY KEY(i,v(10) DESC));";
  assert.match(
    generate(parse(sql, target), target),
    /PRIMARY KEY .*v`\(10\) DESC/,
  );
  assert.equal(validateSchema(sql, target).valid, true);
  assert.equal(validateSchema(sql.replace("10", "21"), target).valid, false);
  for (const key of ["v(0)", "(lower(v))"])
    assert.throws(() => parse(sql.replace("v(10) DESC", key), target));
  const renamed = buildSchema(
    sql + "ALTER TABLE t RENAME COLUMN v TO w;",
    target,
  );
  assert.equal(renamed.tables[0].constraints[0].parts[1].name, "w");
  const fk =
    "CREATE TABLE p(v VARCHAR(20) PRIMARY KEY); CREATE TABLE c(v VARCHAR(20), PRIMARY KEY(v(10)),FOREIGN KEY(v) REFERENCES p(v));";
  assert.equal(buildSchema(fk, target).implicitIndexes.length, 1);
});

test("MySQL guarded index visibility, ALTER INDEX and table default resets", () => {
  const target = { dialect: "mysql", version: "8.4" };
  const sql =
    "CREATE TABLE t(v INT,KEY ix(v) /*!80000 INVISIBLE */) CHARSET=utf8mb4 COLLATE=utf8mb4_bin ROW_FORMAT=COMPRESSED;";
  const script =
    sql +
    "ALTER TABLE t ALTER INDEX ix VISIBLE, ROW_FORMAT=DEFAULT, CHARSET=utf8mb3; CREATE INDEX j ON t(v); ALTER TABLE t ALTER INDEX j INVISIBLE;";
  const generated = generate(parse(script, target), target);
  assert.match(generated, /ALTER INDEX `ix` VISIBLE/);
  const model = buildSchema(generated, target);
  assert.equal(
    model.indexes.find((i) => i.name[0] === "ix").invisible,
    undefined,
  );
  assert.equal(model.indexes.find((i) => i.name[0] === "j").invisible, true);
  assert.deepEqual(model.tables[0].options, { CHARSET: "utf8mb3" });
  assert.throws(() => parse(sql.replace("80000", "80023"), target));
  assert.throws(() => parse(sql.replace(",KEY ix(v)", ""), target));
  assert.throws(() =>
    parse(sql.replace("INVISIBLE", "INVISIBLE UNIQUE"), target),
  );
});
