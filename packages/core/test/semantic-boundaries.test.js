import assert from "node:assert/strict";
import test from "node:test";
import {
  validateSchema,
  inferExpression,
  getFunctions,
  parseExpression,
} from "../dist/index.js";
import { attributes } from "../dist/semantic/attributes.js";
import { assignmentRisks, expressionSize } from "../dist/semantic/size.js";

const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
const myTree = (expression, columns = {}) =>
  inferExpression(expression, my, { columns }).tree;
const pgTree = (expression, columns = {}) =>
  inferExpression(
    expression,
    { ...pg, extensions: ["pgcrypto", "citext"] },
    { columns },
  ).tree;
test("PostgreSQL preserves collation case, qualification and non-default precedence", () => {
  const target = {
    ...pg,
    catalogCollations: [
      {
        name: "Custom",
        schema: "public",
        visible: true,
        encoding: "UTF8",
        deterministic: true,
      },
      {
        name: "C",
        schema: "pg_catalog",
        visible: true,
        encoding: "",
        deterministic: true,
      },
    ],
  };
  for (const [sql, expected] of [
    ['x COLLATE "Custom"', "Custom"],
    ['x COLLATE public."Custom"', "public.Custom"],
    ['x COLLATE pg_catalog."C"', "C"],
  ]) {
    const r = inferExpression(sql, target, { columns: { x: "text" } });
    assert.equal(r.valid, true);
    assert.equal(r.tree.collation, expected);
  }
  assert.equal(
    inferExpression("x COLLATE custom", target, { columns: { x: "text" } })
      .valid,
    null,
  );
  assert.equal(
    inferExpression('1 COLLATE "C"', pg).diagnostics[0].code,
    "NONCOLLATABLE_TYPE",
  );
  assert.equal(pgTree('x COLLATE "C"', { x: "citext" }).collation, "C");
  assert.equal(pgTree("x::citext", { x: "text" }).collation, "default");
  for (const [x, y] of [
    ['text collate "C"', "text"],
    ["text", 'text collate "C"'],
  ])
    assert.equal(pgTree("x || y", { x, y }).collation, "C");
  assert.equal(
    inferExpression("x || y", pg, {
      columns: { x: 'text COLLATE "C"', y: 'text COLLATE "POSIX"' },
    }).diagnostics[0].code,
    "COLLATION_CONFLICT",
  );
});
test("PostgreSQL numeric scale, negative-scale assignment and hash sizes", () => {
  const r = inferExpression("x", pg, {
    columns: { x: "numeric( 8, -2 )" },
    destination: "numeric(6,-1)",
  });
  assert.deepEqual([r.tree.precision, r.tree.scale], [8, -2]);
  assert.deepEqual(r.destinationSize, { precision: 6, scale: -1 });
  assert.deepEqual(r.risks, ["overflow"]);
  for (const [sql, length] of [
    ["md5('x')", 32],
    ["digest('x','md5')", 16],
    ["hmac('x','k','sha1')", 20],
    ["hmac('x','k','sha256')", 32],
    ["digest('x','custom')", undefined],
  ])
    assert.equal(pgTree(sql).length, length, sql);
});
test("MySQL text sizes and collations survive casts, conditionals and concatenation", () => {
  for (const [sql, length] of [
    ["substr('abcd',1,-2)", 0],
    ["substring('abcd',1)", 4],
    ["substring('abcd',1,2)", 2],
    ["concat('a','☺','b')", 3],
    ["if(1=2,'ab','abcd')", 4],
    ["case 1 when 1 then 'abc' when 2 then 'xy' end", 3],
    ["case when 1=2 then 'a' else 'bc' end", 2],
    ["SHA2('x',0)", 64],
  ])
    assert.equal(myTree(sql).length, length, sql);
  assert.equal(
    myTree("CAST('a' AS CHAR CHARACTER SET latin1)").charset,
    "latin1",
  );
  assert.equal(myTree("CAST(1 AS CHAR)").charset, "utf8mb4");
  assert.equal(myTree("1 COLLATE utf8mb4_bin").collation, "utf8mb4_bin");
  const utf = "varchar(6) collate utf8mb4_unicode_ci",
    bin = "varchar(6) collate utf8mb4_bin",
    latin = "varchar(6) charset latin1";
  for (const [x, y, expected] of [
    [utf, bin, "utf8mb4_bin"],
    [bin, utf, "utf8mb4_bin"],
    [utf, latin, "utf8mb4_unicode_ci"],
    [latin, utf, "utf8mb4_unicode_ci"],
  ])
    assert.equal(myTree("concat(x,y)", { x, y }).collation, expected);
  assert.equal(
    inferExpression("x=y", my, {
      columns: { x: latin, y: "text charset ascii" },
    }).diagnostics[0].code,
    "COLLATION_CONFLICT",
  );
});
test("MySQL type aliases, fallback character sets, strict literal checks and date modes", () => {
  const result = validateSchema(
    "CREATE TABLE t(id SERIAL,a NCHAR(5),b VARCHAR(8) ASCII,c CHAR(5) UNICODE,d VARCHAR(8) BYTE,e TEXT CHARACTER SET binary,f CHAR(1) CHARACTER SET binary)",
    my,
  );
  assert.deepEqual(
    result.columns.map((c) => c.type),
    ["bigint", "nchar", "varchar", "char", "varbinary", "blob", "binary"],
  );
  assert.deepEqual(
    result.columns.slice(1, 4).map((c) => c.charset),
    ["utf8mb3", "latin1", "ucs2"],
  );
  assert.throws(
    () =>
      validateSchema("create table t(x text)", {
        ...my,
        characterSet: "bogus",
      }),
    /UNKNOWN_CHARACTER_SET/,
  );
  for (const [body, code] of [
    ["x varchar(2) default 'abcd'", "DEFAULT_TOO_LONG"],
    ["x varchar(4) charset ascii default 'é'", "UNREPRESENTABLE_CHARACTER"],
    ["x date default '0000-00-00'", "INVALID_DATE_DEFAULT"],
    ["x date default '2024-00-31'", "INVALID_DATE_DEFAULT"],
    ["x date default '2023-02-29'", "INVALID_DATE_DEFAULT"],
    ["x date default '2024-13-01'", "INVALID_DATE_DEFAULT"],
    ["x date default '2024-01-32'", "INVALID_DATE_DEFAULT"],
  ])
    assert.equal(
      validateSchema("create table t(" + body + ")", my).diagnostics[0].code,
      code,
      body,
    );
  const ddl = "create table t(x date default '0000-00-00')";
  assert.ok(
    validateSchema(ddl, {
      ...my,
      sqlMode: "NO_ZERO_DATE",
    }).expressions[0].risks.includes("date-coercion"),
  );
  assert.equal(
    validateSchema("create table t(x date default '2023-02-29')", {
      ...my,
      sqlMode: "ALLOW_INVALID_DATES",
    }).valid,
    true,
  );
  assert.equal(
    validateSchema("create table t(x date default '2024-02-29')", my).valid,
    true,
  );
});
test("unsigned propagation, precision and signedness risk", () => {
  for (const expr of ["crc32('x')", "8 << 1", "x+y"])
    assert.equal(
      myTree(expr, { x: "decimal(10,2) unsigned", y: "decimal(6,3) unsigned" })
        .unsigned,
      true,
      expr,
    );
  for (const [expr, p, s] of [
    ["floor(12.34)", 3, 0],
    ["coalesce(10.5,1)", 3, 1],
    ["if(true,1.25,1234)", 6, 2],
    ["x", 10, 0],
  ]) {
    const tree = myTree(expr, { x: "decimal" });
    assert.deepEqual([tree.precision, tree.scale], [p, s], expr);
  }
  for (const [source, destination, risks] of [
    ["int", "int unsigned", ["signedness"]],
    ["decimal unsigned", "int", ["signedness"]],
    ["int unsigned", "bigint", []],
    ["decimal(8,4)", "decimal(8,2)", ["rounding"]],
  ])
    assert.deepEqual(
      inferExpression("x", my, { columns: { x: source }, destination }).risks,
      risks,
    );
});
test("partially typed expressions preserve known precision when scale or length is missing", () => {
  const unknownScale = { ...myTree("ab", { ab: "decimal" }), scale: undefined };
  for (const [source, expected] of [
    ["a+b", { precision: 11, scale: 0 }],
    ["floor(a)", { precision: 10, scale: 0 }],
    ["coalesce(a,b)", { precision: 10, scale: 0 }],
  ])
    assert.deepEqual(
      expressionSize(
        parseExpression(source, my),
        "decimal",
        [unknownScale, unknownScale],
        false,
      ),
      expected,
    );
  assert.deepEqual(assignmentRisks(unknownScale, "decimal", { precision: 7 }), [
    "overflow",
  ]);
  assert.deepEqual(
    assignmentRisks({ ...unknownScale, scale: 2 }, "decimal", {
      precision: 10,
    }),
    ["rounding"],
  );
  assert.deepEqual(
    expressionSize(parseExpression("abs()", my), undefined, [], false),
    {},
  );
});
test("registry isolates plugins, preserves quoted names, and handles absent signatures", () => {
  const ext = {
    extension: "mixed",
    types: [],
    functions: [
      {
        name: "QuoteCase",
        kind: "scalar",
        minArgs: 0,
        maxArgs: 0,
        returns: "integer",
        generated: "allowed",
      },
    ],
  };
  assert.equal(
    getFunctions({ ...pg, plugins: [ext] }, "QuoteCase")[0].returns,
    "integer",
  );
  assert.equal(
    getFunctions(
      { ...pg, plugins: [{ extension: "empty", types: [] }] },
      "QuoteCase",
    ).length,
    0,
  );
  assert.equal(
    getFunctions({ ...pg, catalogCollations: [] }).some((f) => !!f.extension),
    false,
  );
  assert.equal(getFunctions(my, "SHA2")[0].name, "sha2");
  assert.equal(
    inferExpression("VERSION_WITH_UPDATE()", { ...my, version: "26.7" })
      .diagnostics[0].code,
    "FUNCTION_UNAVAILABLE",
  );
});
test("invalid typed input and missing extension information are diagnosed", () => {
  const first = (columns) =>
    inferExpression("x", pg, { columns }).diagnostics[0].code;
  assert.equal(first({ x: "integer unsigned" }), "INVALID_TYPE_MODIFIER");
  assert.equal(first({ x: "text collate ." }), "UNKNOWN_COLLATION");
  assert.equal(first({ x: "" }), "UNRESOLVED_TYPE");
  assert.equal(
    validateSchema("create domain d as int; create table t(x d(2))", pg)
      .diagnostics[0].code,
    "DOMAIN_MODIFIER",
  );
  for (const srid of [32601, 32760, 32800]) {
    const target = {
      ...pg,
      plugins: [
        {
          extension: "postgis",
          types: [
            {
              name: "geography",
              modifiers: [{ values: ["Point"] }, { min: 0, max: 999999 }],
            },
          ],
        },
      ],
      extensions: ["postgis"],
    };
    assert.equal(
      validateSchema("create table t(g geography(Point," + srid + "))", target)
        .diagnostics[0].code,
      srid === 32800 ? "UNKNOWN_GEOGRAPHY_SRID" : "PROJECTED_GEOGRAPHY",
    );
  }
});
test("schema-qualified extension types retain collatability in nested expressions", () => {
  const target = {
    ...pg,
    extensions: ["dictionary"],
    plugins: [
      { extension: "dictionary", types: [{ name: "label", collatable: true }] },
    ],
  };
  const r = inferExpression('x::"public"."label" COLLATE "C"', target, {
    columns: { x: '"public"."label"' },
  });
  assert.equal(r.type, "label");
  assert.equal(r.valid, true);
  assert.equal(r.tree.collation, "C");
  assert.equal(r.tree.children[0].collation, "default");
});
test("partially inferred unsigned sources keep signedness risk even without a width", () => {
  const expression = parseExpression("x", my);
  const risks = [];
  attributes(my, "26.10").assignment(
    expression,
    { ...expression, type: undefined, unsigned: true, children: [] },
    { type: "int", unsigned: false },
    false,
    assert.fail,
    risks,
  );
  assert.deepEqual(risks, ["signedness"]);
});
