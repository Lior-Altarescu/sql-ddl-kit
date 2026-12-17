import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parse,
  generate,
  validateSchema,
  inferExpression,
} from "../dist/index.js";
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
test("resolve PostgreSQL declared, external and missing types including casts", () => {
  for (const sql of [
    "create table t(x nonexistent_type)",
    "create table t(x int default '5'::phantom)",
    "create domain d as missing",
    "create table t(x other.known)",
  ]) {
    const r = validateSchema(sql, pg);
    assert.ok(
      r.diagnostics.some((d) => d.code === "UNKNOWN_TYPE"),
      sql,
    );
  }
  const target = {
    ...pg,
    catalogTypes: [{ name: "known", schema: "shelf", visible: false }],
  };
  assert.equal(
    validateSchema("create table t(x shelf.known)", target).valid,
    true,
  );
  assert.equal(validateSchema("create table t(x known)", target).valid, false);
  const ddl =
    "CREATE TYPE public.status AS ENUM ('active','can''t');CREATE TABLE t(x status DEFAULT ";
  for (const [v, ok] of [
    ["'active'", true],
    ["'can''t'", true],
    ["'missing'", false],
  ])
    assert.equal(validateSchema(ddl + v + ")", pg).valid, ok);
});
test("constraints, defaults and indexes resolve the declared columns", () => {
  for (const target of [pg, my]) {
    for (const sql of [
      "create table t(x int CHECK(missing>0))",
      "create table t(x int, CHECK(other.x>0))",
      "create table t(x int default(missing+1))",
      "create table t(x int default(x+1))",
    ])
      assert.equal(validateSchema(sql, target).valid, false, sql);
    for (const body of ["a int,b int default(a+1)", "a int default(b+1),b int"])
      assert.equal(
        validateSchema("create table t(" + body + ")", target).valid,
        target === my,
      );
  }
  assert.equal(
    validateSchema("create table t(a int,b int check(a>0))", my).valid,
    false,
  );
  assert.equal(
    validateSchema(
      "create table t(a int,b int default (c+1),c int as(a+1))",
      my,
    ).valid,
    false,
  );
  assert.equal(
    validateSchema("create table t(x int);create index i on t(x) where y>0", pg)
      .valid,
    false,
  );
});
test("nested PostgreSQL comparisons convert literals and check subscripts", () => {
  const columns = { n: "integer", a: "integer[]" };
  for (const expr of [
    "n IN ('bad')",
    "n IN ('bad',1)",
    "CASE n WHEN 'bad' THEN 1 END",
    "n BETWEEN 0 AND 'bad'",
    "a[true]",
    "a['bad']",
    "'123'::uuid",
    "'1_'::int",
    "'-0x8001'::smallint",
    String.raw`'{"k":"\u0000"}'::jsonb`,
  ])
    assert.equal(inferExpression(expr, pg, { columns }).valid, false, expr);
  for (const expr of [
    "a[1.5]",
    "'0x_ff'::int",
    "'-0b101'::int",
    "'7_000'::int",
    "'{12345678-1234-5678-ABCD-123456789012}'::uuid",
  ])
    assert.equal(inferExpression(expr, pg, { columns }).valid, true, expr);
});
test("MySQL integer division, modulo and null-safe equality", () => {
  const columns = { u: "int unsigned", d: "decimal(12,3)" };
  for (const [expr, type] of [
    ["u DIV 2", "bigint"],
    ["3 DIV u", "int"],
    ["d MOD 2.01", "decimal"],
    ["u <=> NULL", "int"],
    ["!u", "int"],
    ["u XOR 1", "int"],
  ]) {
    const r = inferExpression(expr, my, { columns });
    assert.equal(r.type, type, expr);
  }
  for (const expr of ["u MOD 2", "u DIV 2"])
    assert.equal(inferExpression(expr, my, { columns }).tree.unsigned, true);
  const sql =
    "CREATE TABLE t(u int, CHECK(!u OR u <=> 4 XOR u MOD 2 = 0 && u DIV 3 > 0))";
  const stmt = parse(sql, my);
  assert.equal(stmt[0].constraints[0].tree.right.operator, "XOR");
  const gen = generate(stmt, my);
  assert.equal(generate(parse(gen, my), my), gen);
});

test("PostgreSQL polymorphic arrays, comparison and logical operators", () => {
  for (const [expr, type] of [
    ["ARRAY[1] || ARRAY[2.5]", "numeric[]"],
    ["ARRAY[1] || 2.5", "numeric[]"],
    ["array_append(ARRAY[1],2.25)", "numeric[]"],
    ["array_cat(array[1],array[3.5])", "numeric[]"],
    ["array_prepend(2.25,ARRAY[1])", "numeric[]"],
    ["array_position(ARRAY[1],2.5,1)", "integer"],
    ["array_fill(2.5,ARRAY[2])", "numeric[]"],
    ["array_sample(ARRAY[1],1)", "integer[]"],
    ["true AND false OR true", "boolean"],
    ["nullif(1,2)", "integer"],
    ["1 NOT IN (2,3)", "boolean"],
    ["1 IS NOT DISTINCT FROM 1", "boolean"],
    ["1 != 2", "boolean"],
    ["current_date", "date"],
    ["current_time", "time with time zone"],
    ["localtime", "time without time zone"],
    ["current_timestamp", "timestamp with time zone"],
    ["localtimestamp", "timestamp without time zone"],
    ["pg_catalog.lower('X')", "text"],
    ["extract(year from date '2020-01-01')", "numeric"],
    ["coalesce(null,null)", "text"],
    ["'abc' || 'def'", "text"],
    ["-1", "integer"],
    ["range_merge(int4range(1,3),int4range(2,4))", "int4range"],
  ]) {
    const r = inferExpression(expr, pg);
    assert.equal(r.type, type, expr);
    assert.equal(r.valid, true, expr);
  }
  for (const expr of [
    "'4'-'3'",
    "array_append(array[1],true)",
    "ARRAY[1] || ARRAY[true]",
    "1 AND 2",
    "'oops'::numeric",
    "'o'::boolean",
    "'bad'::json",
  ])
    assert.equal(inferExpression(expr, pg).valid, false, expr);
  assert.throws(() => inferExpression("1 IN 1", pg));
  assert.equal(
    inferExpression("array[1]", pg, { destination: "bigint[]" }).conversion,
    "implicit",
  );
  assert.equal(inferExpression("array_append($1,1)", pg).valid, null);
});
test("MySQL branch promotion, conversion and time functions", () => {
  for (const [expr, type] of [
    ["if(true,1,'x')", "varchar"],
    ["coalesce('a','b')", "varchar"],
    ["coalesce(NULL,NULL)", "null"],
    ["ceil(1.5)", "bigint"],
    ["ceiling(1.2)", "bigint"],
    ["max(2)", "int"],
    ["json_unquote('a')", "varchar"],
    ["nullif(1,2)", "bigint"],
    ["now()", "datetime"],
    ["curdate()", "date"],
    ["coalesce(x,'')", "longtext"],
    ["concat(y,'')", "varbinary"],
  ]) {
    assert.equal(
      inferExpression(expr, my, { columns: { x: "longtext", y: "binary(4)" } })
        .type,
      type,
      expr,
    );
  }
  assert.equal(
    inferExpression("1", my, {
      destination: "varchar(3) character set invalid",
    }).valid,
    false,
  );
  assert.equal(
    validateSchema("create table t(x int default (y+1),y int default(2+1))", my)
      .valid,
    false,
  );
});
test("schema-qualified extension functions, volatility and unbound operators", () => {
  const p = {
    extension: "lab",
    schema: "lab",
    types: [{ name: "sample" }],
    functions: [
      {
        name: "volatile_label",
        schema: "lab",
        minArgs: 1,
        maxArgs: 1,
        parameters: ["sample"],
        kind: "scalar",
        returns: "text",
        generated: "unknown",
        volatility: "stable",
      },
    ],
    operators: [
      {
        operator: "<==>",
        left: "sample",
        right: "sample",
        result: "boolean",
        immutable: false,
      },
    ],
  };
  const t = { ...pg, extensions: ["lab"], plugins: [p] };
  const check = (expr) =>
    validateSchema(
      "create table t(a lab.sample,b text generated always as(" +
        expr +
        ") stored)",
      t,
    );
  assert.equal(check("lab.volatile_label(a)").valid, null);
  assert.equal(check("a <==> a").diagnostics[0].code, "NON_IMMUTABLE_OPERATOR");
  assert.equal(
    inferExpression("other.volatile_label(a)", t, { columns: { a: "sample" } })
      .valid,
    null,
  );
  assert.equal(inferExpression("1+2", { ...pg, plugins: [p] }).valid, true);
  assert.equal(
    inferExpression("1+2", { ...t, plugins: [{ ...p, operators: undefined }] })
      .valid,
    true,
  );
});
test("numeric promotion, polymorphic ranges, ambiguous operators and generated casts", () => {
  for (const [expr, type] of [
    ["coalesce(1,2)", "bigint"],
    ["greatest(1,2e0)", "double"],
  ])
    assert.equal(inferExpression(expr, my).type, type);
  for (const [expr, type] of [
    ["r + r", "int4range"],
    ["NULL + r", "int4range"],
    ["m * m", "int4multirange"],
    ["r - NULL", "int4range"],
  ])
    assert.equal(
      inferExpression(expr, pg, {
        columns: { r: "int4range", m: "int4multirange" },
      }).type,
      type,
    );
  assert.equal(
    inferExpression("int8range(1,2)+int4range(2,3)", pg).valid,
    false,
  );
  assert.equal(inferExpression("array[1] || 'x'::text", pg).valid, false);
  const table = (expr) =>
    validateSchema(
      "create table t(a int,b text generated always as(" + expr + ") stored)",
      pg,
    );
  assert.equal(table("a::bigint").valid, true);
  assert.equal(table("a::text").valid, true);
  const plugin = {
    extension: "operators",
    types: [],
    operators: ["boolean", "integer"].map((result) => ({
      operator: "<~=>",
      left: "integer",
      right: "integer",
      result,
      immutable: true,
    })),
    functions: [
      {
        name: "only_scalar",
        kind: "scalar",
        generated: "allowed",
        minArgs: 1,
        maxArgs: 1,
        parameters: ["anynonarray"],
        returns: "text",
      },
    ],
  };
  const target = { ...pg, plugins: [plugin], extensions: ["operators"] };
  assert.equal(
    inferExpression("1 <~=> 2", target).diagnostics[0].code,
    "AMBIGUOUS_OPERATOR",
  );
  assert.equal(
    inferExpression("only_scalar(array[1])", target).diagnostics[0].code,
    "ARGUMENT_TYPE_MISMATCH",
  );
  assert.equal(inferExpression("power(true,missing)", pg).valid, false);
  assert.equal(inferExpression("$$abc$$::text", pg).type, "text");
});
test("PostgreSQL resolves NULLIF and unary operands before conversion", () => {
  assert.equal(inferExpression("NULLIF('bad',1)", pg).valid, false);
  assert.equal(inferExpression("-'1'", pg).valid, false);
});
test("PostgreSQL enum and array output casts are not immutable", () => {
  for (const type of ["state", "integer[]"]) {
    const r = validateSchema(
      "CREATE TYPE state AS ENUM ('busy','ready');CREATE TABLE t(x " +
        type +
        ", s text GENERATED ALWAYS AS (x::text) STORED)",
      pg,
    );
    assert.equal(r.diagnostics[0].code, "NON_IMMUTABLE_CAST");
  }
});
