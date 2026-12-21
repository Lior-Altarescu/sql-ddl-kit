import { connect } from "../live-client.js";
import assert from "node:assert/strict";
import {
  generate,
  parse,
  inferExpression,
  validateSchema,
} from "../../dist/index.js";
const [id, image] = process.argv.slice(2),
  pg = image.startsWith("postgres:");
const target = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
  ...(pg ? { extensions: ["vector", "pgcrypto"] } : {}),
};
const { sql, close } = await connect(id, image);
try {
  const columns = {
    n: "int",
    b: "bigint",
    s: "varchar(40)",
    j: pg ? "jsonb" : "json",
    d: "decimal(9,2)",
    f: pg ? "double precision" : "double",
    dt: "date",
    ts: "timestamp",
    ...(pg ? { a: "int[]", v: "vector(3)" } : {}),
  };
  const defs = Object.entries(columns)
    .map(([k, v]) => k + " " + v)
    .join(", ");
  const exprs = [
    "n",
    "n+1",
    "n*b",
    "n/2",
    "n%2",
    "n+1.25",
    "n+f",
    "n*d",
    "d/2",
    "d+f",
    "n>0",
    "n IS NULL",
    "n BETWEEN 1 AND 3",
    "substring(s FROM 1 FOR 3)",
    "position('ab' IN lower(s))",
    "trim(both 'x' from s)",
    "trim(leading from s)",
    "trim(trailing 'x' from s)",
    "s NOT LIKE 'x!_%' ESCAPE '!'",
    ...(pg
      ? [
          "n = ANY(a)",
          "n <> ALL(ARRAY[1,2])",
          "(n>2) IS NOT UNKNOWN",
          "s ILIKE 'x%'",
          "s NOT SIMILAR TO '[ab]%'",
          "s ~* 'x'",
          "s !~* 'ab'",
          "s !~~* 'ab'",
          "n # 4",
          "|/ f",
          "||/ f",
          "@ n",
          "ts AT TIME ZONE 'UTC'",
          "ts AT LOCAL",
          "s IS JSON OBJECT WITH UNIQUE KEYS",
          "s IS NOT JSON SCALAR",
          "n ISNULL",
          "n NOTNULL",
          "n BETWEEN SYMMETRIC 3 AND 1",
          "(ts,ts) overlaps (ts, interval '1 day')",
          "dt AT TIME ZONE 'UTC'",
          "overlay(s placing 'y' from 1 for 2)",
          "substring(s for 2)",
        ]
      : [
          "convert(n, signed)",
          "convert(s, char)",
          "(n>2) is unknown",
          "s REGEXP 'x'",
          "s NOT RLIKE 'ab'",
          "n MEMBER OF (j)",
          "n MEMBER (j)",
          "s SOUNDS LIKE 'sample'",
          "dt + INTERVAL (n+1) DAY",
          "interval(n,2,4)",
          "dt + INTERVAL n DAY",
          "date_add(dt,interval n hour)",
          "timestampdiff(day,dt,ts)",
          "timestampadd(month,n,dt)",
          "n | n & n << 2",
        ]),
    "n IN (1,2)",
    "NOT (n>0)",
    "ABS(n)",
    "ROUND(ABS(d),1)",
    "lower(s)",
    "UPPER(REPLACE(s,'x','y'))",
    "coalesce(n,0)",
    "coalesce(s,'')",
    "CASE WHEN n>0 THEN n ELSE d END",
    "CASE WHEN n>0 THEN s ELSE 'x' END",
    "NULLIF(n,0)",
    "GREATEST(n,b)",
    "EXTRACT(YEAR FROM dt)",
    "CAST(n AS DECIMAL(10,2))",
    "length(s)",
    "1.2",
    "42",
    "true",
    ...(pg
      ? [
          "n+dt",
          "dt-dt",
          "ts-ts",
          "ts + interval '1 day'",
          "j -> 'path'",
          "j ->> 'path'",
          "j #>> '{a,0}'",
          "j @> '{}'::jsonb",
          "j ? 'a'",
          "j['a']",
          "a[1]",
          "array[n,b]",
          "array_length(a,1)",
          "array_append(a,n)",
          "int4range(1,2)+int4range(2,4)",
          "int4multirange(int4range(1,2))*int4multirange(int4range(2,4))",
          "int4range(1,2)+NULL",
          "array_append(a,2.25)",
          "array_prepend(2.25,a)",
          "array_cat(a,ARRAY[2.25])",
          "a || 2.25",
          "a || array[2.25]",
          "array_fill(3.5,ARRAY[2])",
          "array_position(a,2.25)",
          "jsonb_path_query_first(j,'$.a')",
          "lower(j ->> 'path')",
          "encode(digest(lower(j ->> 'path'),'sha256'),'hex')",
          "to_tsvector('english'::regconfig,s)",
          "v <-> v",
          "vector_dims(v)",
          "n::bigint + 2",
          "(n+2)::text || s",
          "date_part('year',ts)",
          "coalesce(null,n)",
          "CASE WHEN n>0 THEN n ELSE f END",
          "1::real+f",
          "s || s",
          "n=1 AND b>3",
          "sqrt(n)",
          "round(n)",
          "power(n,2)",
          "abs(-n)",
          "n+2.0::numeric",
        ]
      : [
          "j -> '$.path'",
          "j ->> '$.path'",
          "LOWER(j ->> '$.path')",
          "SHA2(LOWER(j ->> '$.path'),256)",
          "JSON_EXTRACT(j,'$.x')",
          "JSON_UNQUOTE(JSON_EXTRACT(j,'$.x'))",
          "JSON_LENGTH(j)",
          "JSON_VALID(j)",
          "CONCAT(s,'x')",
          "CONCAT(j->>'$.path','x')",
          "s+1",
          "n/2.0",
          "n&2",
          "IF(n>2,s,'x')",
          "IFNULL(n,0)",
          "ABS(d)",
          "ROUND(n)",
          "YEAR(dt)",
          "CAST(n AS SIGNED)",
          "CAST(s AS CHAR)",
          "CAST(n AS UNSIGNED)",
          "REVERSE(s)",
          "n DIV 2",
          "n MOD 3",
          "n XOR b",
          "d DIV 2",
          "uCASE(s)",
          "n MOD d",
          "d MOD 2.12345",
          "f MOD 2",
          "3 DIV n",
          "ABS(n DIV 2 + b MOD 3)",
          "ROUND(d MOD 2,1)",
          "n+1e0",
          "DATE(ts)",
          "SUBSTRING(s,1,3)",
          "COALESCE(j->>'$.name','')",
          "TRIM(LOWER(s))",
          "JSON_OBJECT('a',n)",
          "JSON_SET(j,'$.x',d)",
          "CRC32(s)",
          "LENGTH(CONCAT(s,s))",
          "POWER(n,2)",
          "CEIL(d)",
          "NULLIF(s,'')",
        ]),
  ];
  const numbers = ["n", "b", "d", "f"];
  for (const a of numbers)
    for (const b of numbers) {
      for (const op of ["+", "-", "*", "/", "<="]) exprs.push(a + op + b);
      exprs.push(
        "coalesce(" + a + "," + b + ")",
        "CASE WHEN n>0 THEN " + a + " ELSE " + b + " END",
        "abs(" + a + "+" + b + ")",
      );
    }
  const setup =
    (pg
      ? "CREATE EXTENSION IF NOT EXISTS pgcrypto;CREATE EXTENSION IF NOT EXISTS vector;"
      : "") +
    "DROP VIEW IF EXISTS inferred; DROP TABLE IF EXISTS inputs; CREATE TABLE inputs(" +
    defs +
    ");";
  const view =
    "CREATE VIEW inferred AS SELECT " +
    exprs.map((expr, i) => expr + " AS c" + i).join(", ") +
    " FROM inputs;";
  const types = (
    await sql(
      setup +
        view +
        (pg
          ? "SELECT format_type(atttypid,null) FROM pg_attribute WHERE attrelid='inferred'::regclass AND attnum>0 ORDER BY attnum;"
          : "SELECT data_type FROM information_schema.columns WHERE table_schema=database() AND table_name='inferred' ORDER BY ordinal_position;"),
    )
  ).split("\n");
  const errors = [];
  const hashes = [224, 256, 384, 512].map((bits) =>
    pg
      ? `encode(digest(lower(j ->> 'path'), 'sha${bits}'), 'hex')`
      : `SHA2(LOWER(j ->> '$.path'),${bits})`,
  );
  const lengths = (
    await sql(
      `INSERT INTO inputs(j) VALUES ('{"path":"Docs/A"}');SELECT ${hashes.map((h) => "LENGTH(" + h + ")").join(",")} FROM inputs;`,
    )
  )
    .split(pg ? "|" : "\t")
    .map(Number);
  assert.deepEqual(
    hashes.map((h) => inferExpression(h, target, { columns }).tree.length),
    lengths,
  );

  if (!pg) {
    const sizes = (
      await sql(
        "SELECT column_name, column_type FROM information_schema.columns WHERE table_schema=database() AND table_name='inferred' ORDER BY ordinal_position;",
      )
    ).split("\n");
    for (const row of sizes) {
      const [id, actual] = row.split("\t"),
        expr = exprs[+id.slice(1)],
        { tree: t } = inferExpression(expr, target, { columns });
      if (
        actual.startsWith("decimal(") &&
        actual !== "decimal(" + t.precision + "," + t.scale + ")"
      )
        errors.push({ expr, actual, precision: t.precision, scale: t.scale });
      if (
        actual.startsWith("varchar(") &&
        t.length !== undefined &&
        actual !== "varchar(" + t.length + ")"
      )
        errors.push({ expr, actual, length: t.length });
    }
  }
  assert.equal(types.length, exprs.length);
  exprs.forEach((expr, i) => {
    try {
      const r = inferExpression(expr, target, { columns });
      if (!r.valid || r.type !== types[i])
        errors.push({
          expr,
          type: r.type,
          actual: types[i],
          diagnostics: r.diagnostics.map((d) => d.message),
        });
    } catch (e) {
      errors.push({ expr, message: e.message });
    }
  });
  const cases = pg
    ? [
        ["n = ANY(array[true])", "boolean"],
        ["n = ANY(a)", "boolean"],
        ["n=true", "boolean"],
        ["trim(n)", "text"],
        ["position(n in n)", "int"],
        ["ts at time zone 3", "timestamptz"],
        ["ts at time zone 'UTC'", "timestamptz"],
        ["trim(leading 'x' from s)", "text"],
        ["n", "bigint"],
        ["b", "int"],
        ["n", "boolean"],
        ["s", "integer"],
        ["s::integer", "integer"],
        ["n", "text"],
        ["j", "json"],
        ["s", "jsonb"],
        ["dt", "timestamp"],
        ["dt", "timestamptz"],
        ["dt::timestamptz", "timestamptz"],
        ["n + 'bad'", "int"],
        ["coalesce(n,'invalid')", "int"],
        ["n LIKE '1%'", "boolean"],
        ["n IS TRUE", "boolean"],
        ["s||dt", "text"],
        ["ts::text", "text"],
        ["ts", "text"],
        ["n+s", "integer"],
        ["coalesce(n,s)", "text"],
        ["CASE WHEN n THEN 1 ELSE 0 END", "int"],
        ["array[n,b]", "int[]"],
        ["j->>'x'", "int"],
        ["(j->>'x')::int", "int"],
        ["n::date", "date"],
        ["n+1.25", "int"],
        ["v <-> v", "double precision"],
        ["lower(s)", "uuid"],
        ["abs(n)+d", "numeric"],
        ["s || n", "text"],
        ["'bad'", "int"],
        ["'bad'::integer", "int"],
        ["'2147483648'", "int"],
        ["'123'", "int"],
      ]
    : [
        ["n", "bigint"],
        ["b", "int"],
        ["s", "int"],
        ["s", "date"],
        ["s", "json"],
        ["n", "varchar(2)"],
        ["n", "date"],
        ...(target.version === "8.4" ? [] : [["n", "vector(3)"]]),
        ["j->>'$.a'", "int"],
        ["d/2", "int"],
        ["SHA2(LOWER(j->>'$.path'),256)", "char(64)"],
        ["s+1", "double"],
        ["n", "decimal(5,2)"],
        ["coalesce(s,n)", "varchar(32)"],
      ];
  for (const [i, [expr, dest]] of cases.entries()) {
    const ddl = `CREATE TEMPORARY TABLE assign_${i}(${defs}, z ${dest} GENERATED ALWAYS AS (${expr}) STORED);`;
    let accepted = true,
      reason;
    try {
      await sql(ddl);
    } catch (e) {
      if (!e.isSqlError) throw e;
      accepted = false;
      reason = e.stderr;
    }
    try {
      const result = validateSchema(ddl, target);
      if (result.valid !== accepted)
        errors.push({
          expr,
          dest,
          accepted,
          reason,
          diagnostics: result.diagnostics.map((d) => d.message),
        });
    } catch (e) {
      errors.push({ expr, dest, message: e.message });
    }
  }
  if (pg) {
    for (const [i, [source, dest, value, expected]] of [
      ["varchar(20)", "varchar(2)", "'long'", "truncation"],
      ["bigint", "smallint", "99999", "overflow"],
      ["numeric(9,2)", "int", "3.75", "rounding"],
    ].entries()) {
      const ddl = `CREATE TEMPORARY TABLE narrow_${i}(x ${source},y ${dest} GENERATED ALWAYS AS (x) STORED);`;
      assert.ok(
        validateSchema(ddl, target).expressions[0].risks.includes(expected),
        ddl,
      );
      const insert =
        ddl + ` INSERT INTO narrow_${i}(x) VALUES (${value}) RETURNING y;`;
      if (expected === "rounding") assert.equal(await sql(insert), "4");
      else
        await assert.rejects(
          () => sql(insert),
          (e) => /too long|out of range/.test(e.stderr),
        );
    }
  } else {
    for (const [i, [source, dest, value, code]] of [
      ["varchar(20)", "int", "'oops'", 1366],
      ["int", "varchar(2)", "12345", 1406],
      ["int", "tinyint", "999", 1264],
    ].entries()) {
      const ddl = `CREATE TEMPORARY TABLE narrowing_${i}(x ${source}, y ${dest} AS (x) STORED);`;
      const inference = validateSchema(ddl, target).expressions[0];
      assert.ok(
        inference.risks.includes(
          { 1366: "value-dependent", 1406: "truncation", 1264: "overflow" }[
            code
          ],
        ),
        ddl,
      );
      await assert.rejects(
        () => sql(ddl + ` INSERT INTO narrowing_${i}(x) VALUES (${value});`),
        (e) => e.stderr.includes("ERROR " + code),
      );
    }
  }
  console.log(
    image,
    exprs.length,
    "view types,",
    cases.length,
    "DDL comparisons",
    JSON.stringify(errors),
  );
  assert.equal(errors.length, 0);

  // Compare stored results as well as the catalog type of each expression.
  const expressions = [
    ["int", "position('b' in lower(s))"],
    ["varchar(30)", "substring(s from 2 for 3)"],
    ["varchar(30)", "trim(leading 'x' from s)"],
    ["int", "case when s like 'x!_%' escape '!' then 1 else 0 end"],
    ["int", "case when n between 2 and 4 then n*3 else 0 end"],
    ...(pg
      ? [
          ["boolean", "n = ANY(array[2,4])"],
          ["boolean", "s ilike 'x%'"],
          ["text", "overlay(s placing 'X' from 2 for 1)"],
          ["boolean", "s !~* '^a'"],
          ["int", "n # 4"],
        ]
      : [
          ["date", "date_add(dt,interval n day)"],
          ["int", "timestampdiff(month,dt,date_add(dt,interval 1 month))"],
          ["int", "convert(n,signed)"],
          ["int", "n | n & n << 2"],
        ]),
  ];
  const ddl =
    "CREATE TABLE expr_round_trip(n int,s varchar(30),dt date," +
    expressions
      .map(
        ([type, x], i) =>
          "v" + i + " " + type + " GENERATED ALWAYS AS (" + x + ") STORED",
      )
      .join(",") +
    ")";
  const printed = generate(parse(ddl, target), target);

  function values(statement) {
    return sql(
      "DROP TABLE IF EXISTS expr_round_trip;" +
        statement.replace(/;$/, "") +
        "; INSERT INTO expr_round_trip(n,s,dt) VALUES(2,'x_ab','2025-01-31'),(5,'abc','2024-02-29'),(4,'xxx','2023-10-12'); SELECT * FROM expr_round_trip ORDER BY n; DROP TABLE expr_round_trip;",
    );
  }
  const original = await values(ddl);
  assert.equal(original.split("\n").length, 3);
  assert.equal(await values(printed), original);
  console.log(
    image,
    expressions.length * 3,
    "generated values matched after SQL regeneration",
  );
} finally {
  await close();
}
