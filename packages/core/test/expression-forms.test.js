import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseExpression,
  parse,
  generate,
  inferExpression,
} from "../dist/index.js";
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
for (const version of ["18", "19"]) {
  test(
    "PostgreSQL " +
      version +
      " recognizes every catalog prefix and binary operator",
    async () => {
      const { prefix, binary } = await import(
        "../dist/semantic/operators-" + version + ".js"
      );
      for (const op of prefix)
        assert.equal(
          parseExpression(op + " n", { ...pg, version }).operator,
          op,
        );
      for (const op of binary)
        assert.equal(
          parseExpression("x " + op + " y", { ...pg, version }).operator,
          op,
        );
    },
  );
}
for (const db of [pg, my]) {
  test(db.dialect + " SQL expression syntax survives generation", () => {
    const common = [
      "POSITION('a' IN LOWER(s))>0",
      "TRIM(BOTH 'x' FROM s)='ab'",
      "trim(leading from s)='x'",
      "trim('x' from s)='a'",
      "substring(s from 1 for n)='xx'",
      "substring(s from 2)='b'",
      "s NOT LIKE '!_%' ESCAPE esc",
    ];
    const forms =
      db === pg
        ? [
            "s ILIKE '%a'",
            "s NOT SIMILAR TO 'a' ESCAPE '!'",
            "s ~* 'a'",
            "s !~~* 'b'",
            "overlay(s placing 'r' from 1 for n)='x'",
            "overlay(s placing 'a' from n)='xx'",
            "substring(s for 2)='x'",
            "substring(s for 2 from 1)='a'",
            "ts AT TIME ZONE 'UTC' IS NOT NULL",
            "|/ n>0",
          ]
        : [
            "n MEMBER OF (j)",
            "s NOT REGEXP 'a'",
            "s RLIKE 'x'",
            "dt + INTERVAL n DAY > dt",
            "timestampdiff(year,dt,dt)=0",
            "timestampadd(day,n,dt)>dt",
          ];
    for (const expr of [...forms, ...common]) {
      const ddl = "CREATE TABLE t(n int, CHECK (" + expr + "))";
      const out = generate(parse(ddl, db), db);
      assert.equal(generate(parse(out, db), db), out, expr);
    }
  });
}
test("syntax-specific operands and result types", () => {
  for (const [db, sql, type] of [
    [my, "dt + interval n day", "date"],
    [my, "date_add(dt,interval n hour)", "datetime"],
    [my, "timestampadd(day,n,dt)", "date"],
    [my, "tm - interval 2 second", "time"],
    [my, "date_add(tm,interval 1 day)", "datetime"],
    [my, "date_sub('2025-01-01',interval 1 day)", "varchar"],
    [my, "trim('a' from s)", "varchar"],
    [my, "n member of (j)", "int"],
    [my, "s rlike 'x'", "int"],
    [pg, "trim(s)", "text"],
    [pg, "trim(both 'a' from s)", "text"],
    [pg, "trim(both 'a'::bytea from s::bytea)", "bytea"],
    [pg, "position('a' in s)", "integer"],
    [pg, "ts at time zone 'UTC'", "timestamp with time zone"],
    [
      pg,
      "ts at time zone 'UTC' at time zone 'GMT'",
      "timestamp without time zone",
    ],
    [pg, "tm::timetz at time zone 'UTC'", "time with time zone"],
    [pg, "dt at time zone 'UTC'", "timestamp without time zone"],
    [pg, "s ilike 'x' escape '!'", "boolean"],
  ]) {
    const r = inferExpression(sql, db, {
      columns: {
        s: "varchar(40)",
        tm: "time",
        ts: "timestamp",
        dt: "date",
        n: "int",
        j: "json",
      },
    });
    assert.equal(r.type, type, sql + " " + JSON.stringify(r.diagnostics));
    if (sql === "trim('a' from s)") assert.equal(r.tree.length, 40);
  }
  assert.equal(inferExpression("1 at time zone 'UTC'", pg).valid, false);
});
test("expressions enforce dialect and precedence", () => {
  for (const [db, expr] of [
    [pg, "s regexp 'x'"],
    [pg, "s similar 'x'"],
    [my, "s ilike 'x'"],
    [my, "n member of j"],
    [my, "timestampdiff(bad,a,b)"],
    [my, "interval 1 wrong"],
    [my, "trim(leading s)"],
    [pg, "s like '%' escape"],
    [pg, "a at time 'utc'"],
    [pg, "position(x)"],
    [pg, "trim(from s"],
  ])
    assert.throws(() => parseExpression(expr, db), expr);
  assert.equal(parseExpression("n | n & n << 2", my).right.operator, "&");
  assert.equal(parseExpression("2 + 3 ^ 2 * 4", my).right.left.operator, "^");
  assert.equal(parseExpression("a = b IS NOT NULL", pg).operator, "IS NOT");
  assert.equal(parseExpression("n- -n", pg).right.operator, "-");
});
test("SQL quantified comparisons and type conversion", () => {
  for (const [db, expr] of [
    [my, "convert(n, signed) > 1"],
    [my, "convert(s, decimal(8,2)) > 1"],
    [pg, "n = ANY(ARRAY[1,2])"],
    [pg, "n <> ALL(ARRAY[1,2])"],
    [pg, "n < SOME(ARRAY[1,2])"],
    [pg, "(n>0) is unknown"],
    [my, "(n>0) is not unknown"],
  ]) {
    const ddl = "create table t(n int,s text,check(" + expr + "))";
    const out = generate(parse(ddl, db), db);
    assert.equal(generate(parse(out, db), db), out);
    assert.equal(
      inferExpression(expr, db, { columns: { n: "int", s: "text" } }).valid,
      true,
      expr,
    );
  }
  for (const expr of [
    "1 = ANY(1)",
    "1 + ALL(array[1])",
    "1 = ANY(array[true])",
    "1 is unknown",
  ])
    assert.equal(inferExpression(expr, pg).valid, false, expr);
  assert.equal(parseExpression("not x and y", my).operator, "AND");
});
test("every registered name has a parseable call shape", async () => {
  const { getFunctions } = await import("../dist/index.js");
  for (const [dialect, versions] of [
    ["mysql", ["8.4", "9.7", "26.7", "26.10"]],
    ["postgresql", ["18", "19"]],
  ]) {
    for (const version of versions) {
      const config = { dialect, version };
      for (const entry of getFunctions(config)) {
        const name = entry.name;
        const forms = {
          json_value: "json_value(x,'$.a')",
          cast: "cast(x as signed)",
          convert: dialect === "mysql" ? "convert(x,signed)" : "convert(x,y,z)",
          position: "position(x in y)",
          timestampadd: "timestampadd(day,x,y)",
          timestampdiff: "timestampdiff(day,x,y)",
          overlay: "overlay(x placing y from 1)",
          like: "pg_catalog.like(x,y)",
        };
        const sql = Object.hasOwn(forms, name)
          ? forms[name]
          : name + "(" + Array(entry.minArgs).fill("x").join(",") + ")";
        assert.doesNotThrow(() => parseExpression(sql, config), sql);
      }
    }
  }
});

test("SQL special forms honor native PostgreSQL overloads", () => {
  for (const expr of [
    "trim(4)",
    "position(1 in 2)",
    "timestamp '2024-01-01' at time zone 3",
  ])
    assert.equal(inferExpression(expr, pg).valid, false, expr);
  for (const expr of [
    "trim(leading from 'abc')",
    "trim(trailing 'c' from 'abc')",
    "position('a' in 'abc')",
  ])
    assert.equal(inferExpression(expr, pg).valid, true, expr);
});
test("postfix predicates and dialect precedence", () => {
  for (const [db, expr] of [
    [my, "'Robert' sounds like 'Rupert'"],
    [my, "n member (j)"],
    [my, "dt + interval (n+1) day > dt"],
    [my, "interval(n,2,4)>0"],
    [pg, "j is json"],
    [pg, "s is not json scalar without unique"],
    [pg, "s is json object with unique keys"],
    [pg, "n isnull"],
    [pg, "n notnull"],
    [pg, "n not between symmetric 4 and 2"],
    [pg, "n between asymmetric 1 and 2"],
    [pg, "ts at local is not null"],
    [pg, "(ts, ts) overlaps (ts, interval '1 day')"],
  ]) {
    const out = generate(
      parse("create table t(n int,check(" + expr + "))", db),
      db,
    );
    assert.equal(generate(parse(out, db), db), out);
    const r = inferExpression(expr, db, {
      columns: {
        j: db === pg ? "jsonb" : "json",
        n: "int",
        s: "text",
        dt: "date",
        ts: "timestamp",
      },
    });
    assert.equal(r.valid, true, expr + JSON.stringify(r.diagnostics));
  }
  for (const x of [
    "1 is json",
    "1 overlaps (1,2)",
    "(1,2,3) overlaps (4,5)",
    "(1,2) overlaps 3",
    "(1,2) overlaps (2,3,4)",
  ])
    assert.equal(inferExpression(x, pg).valid, false, x);
});
test("MySQL converts strings used by numeric functions in every supported release", () => {
  for (const version of ["8.4", "9.7", "26.7", "26.10"]) {
    for (const fn of ["abs", "round", "ceil", "floor"]) {
      const r = inferExpression(fn + "('1.25')", { dialect: "mysql", version });
      assert.equal(r.type, "double");
      assert.equal(r.tree.children[0].convertedTo, "double");
    }
  }
});
