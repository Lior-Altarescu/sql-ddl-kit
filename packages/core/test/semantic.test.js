import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getFunctions,
  validateSchema,
  parse,
  generate,
} from "../dist/index.js";
import { readFileSync } from "node:fs";
const my = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
const ddl = (expr, storage = "stored") =>
  `CREATE TABLE t (s text, n int, y text GENERATED ALWAYS AS (${expr}) ${storage});`;
const codes = (sql, t) => validateSchema(sql, t).diagnostics.map((d) => d.code);
for (const target of [my, pg]) {
  test(target.dialect + " original hash, aggregate and location", () => {
    const sql = readFileSync(
      "test/complex/path-" + target.dialect + ".sql",
      "utf8",
    );
    assert.equal(validateSchema(sql, target).valid, true);
    const bad = ddl(
      target === my ? "concat(s, UUID())" : "lower(concat(s,'x'))",
    );
    const result = validateSchema(bad, target);
    assert.equal(result.valid, false);
    const [d] = result.diagnostics;
    assert.equal(d.table, "t");
    assert.equal(d.column, "y");
    assert.equal(d.code, "DISALLOWED_GENERATED_FUNCTION");
    assert.equal(
      bad.slice(d.start.offset, d.end.offset),
      target === my ? "UUID()" : "concat(s,'x')",
    );
    assert.deepEqual(codes(ddl("COUNT(*)"), target), [
      "DISALLOWED_GENERATED_FUNCTION",
    ]);
    assert.match(
      generate(parse(ddl("COUNT(*)"), target), target),
      /count\(\*\)/i,
    );
  });
}
test("MySQL 8.4 rejects newer vector functions and retains SHA2", () => {
  const lts = { ...my, version: "8.4" };
  const expression = ddl("VECTOR_TO_STRING(STRING_TO_VECTOR(s))");
  assert.deepEqual(codes(expression, lts), [
    "FUNCTION_UNAVAILABLE",
    "FUNCTION_UNAVAILABLE",
  ]);
  assert.deepEqual(codes(expression, { ...my, version: "9.7" }), []);
  assert.equal(getFunctions(lts, "STRING_TO_VECTOR").length, 0);
  assert.deepEqual(getFunctions(lts, "SHA2")[0].arities, [2]);
  assert.deepEqual(codes(ddl("SHA2(LOWER(s),256)"), lts), []);
  assert.deepEqual(codes(ddl("MD5(s)"), lts), []);
});

test("catalog versions and mutation isolation", () => {
  const old = { ...pg, version: "18" },
    recent = { ...pg, version: "19" };
  assert.equal(getFunctions(old, "to_regdatabase").length, 0);
  assert.ok(getFunctions(recent, "to_regdatabase").length);
  assert.deepEqual(codes(ddl("to_regdatabase(s)"), old), [
    "FUNCTION_UNAVAILABLE",
  ]);
  assert.equal(
    getFunctions({ ...my, version: "26.7" }, "VERSION_WITH_UPDATE").length,
    0,
  );
  const sig = getFunctions(my, "sha2")[0];
  sig.arities.length = 0;
  assert.deepEqual(getFunctions(my, "SHA2")[0].arities, [2]);
  assert.throws(() => getFunctions({ ...my, version: "18" }), RangeError);
});
test("MySQL signatures, variable argument pairs and dependencies", () => {
  for (const expr of [
    "SHA2(s)",
    "JSON_SET(s,'$.k')",
    "JSON_OBJECT('a')",
    "ABS(n,n)",
  ])
    assert.deepEqual(codes(ddl(expr), my), ["INVALID_ARGUMENT_COUNT"]);
  for (const expr of [
    "JSON_SET(s,'$.k',1,'$.n',n)",
    "JSON_OBJECT()",
    "SHA2(s,256)",
    "ROUND(ABS(n))",
  ])
    assert.deepEqual(codes(ddl(expr), my), []);
  assert.deepEqual(
    codes(
      "CREATE TABLE t(id INT AUTO_INCREMENT PRIMARY KEY,y int AS (id+1))",
      my,
    ),
    ["AUTO_INCREMENT_REFERENCE"],
  );
  assert.deepEqual(
    codes("CREATE TABLE t(x int,y int AS (x+1),z int AS (y+1))", my),
    [],
  );
  assert.deepEqual(
    codes("CREATE TABLE t(x int,y int AS (z+1),z int AS (x+1))", my),
    ["GENERATED_COLUMN_REFERENCE"],
  );
  assert.deepEqual(
    codes("CREATE TABLE t(v vector(3), n int AS (vector_dim(v)))", my),
    ["VECTOR_COLUMN_REFERENCE"],
  );
});
test("PostgreSQL overloads, extension requirements and virtual restrictions", () => {
  assert.deepEqual(codes(ddl("digest(s,'sha256')"), pg), ["MISSING_EXTENSION"]);
  assert.deepEqual(
    codes("CREATE EXTENSION pgcrypto;" + ddl("digest(s,'sha256')"), pg),
    [],
  );
  assert.deepEqual(
    codes(ddl("digest(s,'sha256')", "virtual"), {
      ...pg,
      extensions: ["pgcrypto"],
    }),
    ["DISALLOWED_GENERATED_FUNCTION"],
  );
  assert.deepEqual(codes(ddl("sha256(s)"), pg), ["ARGUMENT_TYPE_MISMATCH"]);
  assert.deepEqual(codes(ddl("date_part('year',s::timestamp)"), pg), []);
  assert.deepEqual(codes(ddl("date_part('year',s::timestamptz)"), pg), [
    "DISALLOWED_GENERATED_FUNCTION",
  ]);
  assert.deepEqual(codes(ddl("to_tsvector(s)"), pg), [
    "DISALLOWED_GENERATED_FUNCTION",
  ]);
  assert.deepEqual(codes(ddl("to_tsvector('simple'::regconfig,s)"), pg), []);
  const result = validateSchema(ddl("my_private_fn(s)"), pg);
  assert.equal(result.valid, null);
  assert.equal(result.complete, false);
  assert.deepEqual(codes(ddl("pg_catalog.no_such_fn(s)"), pg), [
    "UNKNOWN_FUNCTION",
  ]);
});
test("defaults, checks, partial indexes and final schema replay", () => {
  assert.deepEqual(
    codes(
      "CREATE TABLE t(d timestamp DEFAULT now(),x INT CHECK (random()>0));",
      pg,
    ),
    [],
  );
  assert.deepEqual(codes("CREATE TABLE t(x INT CHECK (RAND()>0));", my), [
    "DISALLOWED_CHECK_FUNCTION",
  ]);
  assert.deepEqual(
    codes(
      "CREATE TABLE t(x int); CREATE INDEX bad ON t(x) WHERE random()>0;",
      pg,
    ),
    ["DISALLOWED_INDEX_FUNCTION"],
  );
  assert.deepEqual(
    codes(
      "CREATE TABLE t(x int); ALTER TABLE t ADD COLUMN y float GENERATED ALWAYS AS (random()) STORED;",
      pg,
    ),
    ["DISALLOWED_GENERATED_FUNCTION"],
  );
  assert.deepEqual(
    codes(ddl("lower(s)", "virtual") + " CREATE INDEX bad ON t(y);", pg),
    ["VIRTUAL_COLUMN_INDEX"],
  );
});

test("PostgreSQL rejects virtual references in functional and partial indexes", () => {
  for (const suffix of ["((lower(y)))", "(n) WHERE y IS NOT NULL"]) {
    const sql = ddl("lower(s)", "virtual") + " CREATE INDEX i ON t" + suffix;
    assert.deepEqual(codes(sql, pg), ["VIRTUAL_COLUMN_INDEX"]);
    assert.deepEqual(codes(sql.replace("virtual", "stored"), pg), []);
  }
});
