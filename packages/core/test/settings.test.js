import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parse,
  parseExpression,
  generate,
  validateSchema,
  inferExpression,
  getFunctions,
  getExtensionTypes,
  getCollations,
} from "../dist/index.js";
const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
test("database, table and column charset precedence", () => {
  const target = { ...mysql, characterSet: "latin1" };
  const { columns, valid } = validateSchema(
    `CREATE TABLE t(a varchar(5),b char(2) charset utf8mb4,c varchar(9) collate latin1_bin,d varchar(6) charset binary,e char(2) binary) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;CREATE TABLE other(s TEXT);`,
    target,
  );
  assert.equal(valid, true);
  assert.deepEqual(
    columns.map((c) => c.collation),
    [
      "utf8mb4_unicode_ci",
      "utf8mb4_0900_ai_ci",
      "latin1_bin",
      undefined,
      "utf8mb4_bin",
      "latin1_swedish_ci",
    ],
  );
  assert.equal(columns[3].type, "varbinary");
  assert.equal(getCollations(mysql).length, 286);
  assert.equal(getCollations(pg).length, 880);
});
test("character, collation, encoding and width errors", () => {
  for (const [body, code] of [
    [
      "s varchar(3) charset latin1 collate utf8mb4_bin",
      "COLLATION_CHARSET_MISMATCH",
    ],
    ["s text character set nonsense", "UNKNOWN_CHARACTER_SET"],
    ["s text collate bad", "UNKNOWN_COLLATION"],
    [
      "s text collate latin1_bin collate utf8mb4_bin",
      "DUPLICATE_CHARACTER_ATTRIBUTE",
    ],
    ["s varchar(16384) charset utf8mb4", "COLUMN_TOO_WIDE"],
    ["s varchar(5) charset utf8mb3 default '😀'", "UNREPRESENTABLE_CHARACTER"],
  ])
    assert.equal(
      validateSchema("CREATE TABLE t(" + body + ");", mysql).diagnostics[0]
        .code,
      code,
    );
  assert.equal(
    validateSchema("CREATE TABLE t(x varchar(16384));", {
      ...mysql,
      sqlMode: "",
    }).columns[0].type,
    "mediumtext",
  );
  assert.equal(
    validateSchema('CREATE TABLE t(x int COLLATE "C")', pg).valid,
    false,
  );
  assert.equal(
    validateSchema('CREATE TABLE t(x text COLLATE "C.utf8")', {
      ...pg,
      encoding: "LATIN1",
    }).valid,
    false,
  );
  assert.equal(
    validateSchema('CREATE TABLE t(x text COLLATE "new_locale")', {
      ...pg,
      collations: ["new_locale"],
    }).valid,
    true,
  );
  assert.equal(
    validateSchema('CREATE TABLE t(x text COLLATE "new_locale")', pg).valid,
    null,
  );
  assert.throws(() => parse("CREATE TABLE t(x int unsigned);", pg));
  assert.throws(() =>
    parse("CREATE TABLE t(s varchar(3) CHARACTER SET latin1);", pg),
  );
});
test("expression collation resolution and round trips", () => {
  const columns = {
    x: "text collate utf8mb4_general_ci",
    y: "text collate utf8mb4_unicode_ci",
  };
  assert.equal(
    inferExpression("x=y", mysql, { columns }).diagnostics[0].code,
    "COLLATION_CONFLICT",
  );
  assert.equal(
    inferExpression("x COLLATE utf8mb4_bin = y", mysql, { columns }).valid,
    true,
  );
  assert.equal(
    inferExpression("concat(x,y)", mysql, { columns }).tree.collation,
    "utf8mb4_bin",
  );
  assert.equal(
    inferExpression("LOWER(_latin1'Hello')", mysql).tree.charset,
    "latin1",
  );
  assert.equal(
    inferExpression("convert('abc' using latin1)", mysql).tree.collation,
    "latin1_swedish_ci",
  );
  assert.equal(
    inferExpression(`'a' COLLATE "C" = 'b' COLLATE "POSIX"`, pg).valid,
    false,
  );
  for (const [target, sql] of [
    [
      mysql,
      "CREATE TABLE t(x TEXT,y TEXT AS (CONVERT(x USING latin1) COLLATE latin1_bin))",
    ],
    [
      pg,
      'CREATE TABLE t(x text, y text GENERATED ALWAYS AS (lower(x::text COLLATE "C")) STORED)',
    ],
  ]) {
    const rendered = generate(parse(sql, target), target);
    assert.equal(validateSchema(rendered, target).valid, true);
    assert.equal(generate(parse(rendered, target), target), rendered);
  }
});
test("unsigned bounds, zerofill, sign changes, decimal division", () => {
  const columns = { u: "INT UNSIGNED", n: "int" };
  assert.equal(inferExpression("u-n", mysql, { columns }).tree.unsigned, true);
  assert.equal(
    inferExpression(
      "u-n",
      { ...mysql, sqlMode: "NO_UNSIGNED_SUBTRACTION" },
      { columns },
    ).tree.unsigned,
    false,
  );
  assert.equal(
    inferExpression("u", mysql, { columns, destination: "int" }).risks.includes(
      "signedness",
    ),
    true,
  );
  assert.equal(
    inferExpression("cast(n as unsigned)", mysql, { columns }).tree.unsigned,
    true,
  );
  assert.equal(
    inferExpression("n/2", { ...mysql, divPrecisionIncrement: 9 }, { columns })
      .tree.scale,
    9,
  );
  assert.equal(
    validateSchema("create table t(x int zerofill)", mysql).columns[0].unsigned,
    true,
  );
  for (const [type, lo, hi] of [
    ["tinyint", "-128", "127"],
    ["int unsigned", "0", "4294967295"],
    ["bigint unsigned", "0", "18446744073709551615"],
    ["bigint", "-9223372036854775808", "9223372036854775807"],
  ]) {
    for (const [value, valid] of [
      [lo, true],
      [hi, true],
      [BigInt(lo) - 1n, false],
      [BigInt(hi) + 1n, false],
    ])
      assert.equal(
        validateSchema(`CREATE TABLE t(x ${type} DEFAULT ${value})`, mysql)
          .valid,
        valid,
      );
  }
});
test("session settings take effect at their own statement and stay local", () => {
  const sql = String.raw`SET @@SESSION.sql_mode='ANSI,NO_BACKSLASH_ESCAPES';SET NAMES latin1; CREATE TABLE "quoted" ("a" REAL,b varchar(6) DEFAULT 'a\', c varchar(10) AS (b||'x')); SET SESSION sql_mode=''; SET div_precision_increment=7; CREATE TABLE t(n REAL,x DECIMAL(18,7) AS (1/2));`;
  const r = validateSchema(sql, mysql);
  assert.equal(r.valid, true);
  assert.equal(r.columns[0].type, "float");
  assert.equal(r.columns[3].type, "double");
  assert.equal(r.expressions[0].tree.charset, "latin1");
  assert.equal(r.expressions[1].type, "varchar");
  assert.equal(r.expressions[2].tree.scale, 7);
  assert.equal(
    validateSchema(generate(parse(sql, mysql), mysql), mysql).valid,
    true,
  );
  assert.equal(inferExpression("'a'||'b'", mysql).type, "int");
  assert.equal(
    parseExpression("NOT 2=1", { ...mysql, sqlMode: "HIGH_NOT_PRECEDENCE" })
      .kind,
    "Binary",
  );
  assert.equal(parseExpression("NOT 2=1", mysql).kind, "Unary");
  assert.throws(() => parse("SET sql_mode='NO_AUTO_CREATE_USER';", mysql));
  assert.equal(
    parse(
      String.raw`SET standard_conforming_strings TO off; CREATE TABLE t(s text DEFAULT 'isn\'t');`,
      pg,
    ).length,
    2,
  );
  assert.throws(() =>
    parse(String.raw`CREATE TABLE t(s text DEFAULT 'isn\'t');`, pg),
  );
});
test("extension types, schemas, modifiers, casts and functions are opt-in", () => {
  assert.equal(getExtensionTypes(pg).length, 31);
  const plugin = {
    extension: "example_geo",
    schema: "geo",
    types: [
      {
        name: "location",
        modifiers: [{ values: ["Point", "Line"] }, { min: 1, max: 9999 }],
      },
    ],
    casts: [
      { from: "location", to: "text", context: "implicit", immutable: true },
    ],
    operators: [
      {
        operator: "<~=>",
        left: "location",
        right: "location",
        result: "double precision",
        immutable: true,
      },
    ],
    functions: [
      {
        name: "location_label",
        kind: "scalar",
        minArgs: 1,
        maxArgs: 1,
        parameters: ["location"],
        returns: "text",
        volatility: "immutable",
        generated: "allowed",
      },
    ],
  };
  const target = { ...pg, plugins: [plugin], extensions: ["example_geo"] };
  const ddl =
    "CREATE TABLE t(x geo.location(Point,4326),y geo.location(Line,4326)[],z other.location);";
  const r = validateSchema(ddl, target);
  assert.deepEqual(
    r.columns.map((c) => c.extension),
    ["example_geo", "example_geo", undefined],
  );
  assert.equal(r.columns[1].type, "location[]");
  assert.throws(() =>
    parse("CREATE TABLE t(x location(Triangle,4326))", target),
  );
  assert.throws(() => parse("CREATE TABLE t(x location(Point,10000))", target));
  const columns = { a: "location", b: "location" };
  assert.equal(
    inferExpression("a <~=> b", target, { columns }).type,
    "double precision",
  );
  assert.equal(
    inferExpression("location_label(a)", target, { columns }).type,
    "text",
  );
  assert.equal(inferExpression("lower(a)", target, { columns }).valid, true);
  assert.equal(getFunctions(pg, "location_label").length, 0);
  assert.equal(parse(ddl, pg)[0].columns[0].dataType.extension, undefined);
  assert.equal(
    validateSchema(
      "CREATE EXTENSION hstore;CREATE TABLE t(x hstore, y citext);",
      pg,
    ).columns[0].extension,
    "hstore",
  );
});
test("time zone modifiers survive column and cast inference", () => {
  assert.deepEqual(
    validateSchema(
      "CREATE TABLE t(a timestamp(3) WITH TIME ZONE,b time with time zone[])",
      pg,
    ).columns.map((c) => c.type),
    ["timestamp with time zone", "time with time zone[]"],
  );
  assert.equal(
    inferExpression("x::timestamp with time zone", pg, {
      columns: { x: "date" },
    }).type,
    "timestamp with time zone",
  );
});
