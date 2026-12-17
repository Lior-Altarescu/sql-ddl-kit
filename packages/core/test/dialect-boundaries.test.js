import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parse,
  parseExpression,
  generate,
  resolveJsonPath,
  getCollations,
  getExtensionTypes,
  validateSchema,
  SqlSyntaxError,
} from "../dist/index.js";

const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
test("dialect configuration validates server bounds before parsing", () => {
  assert.throws(
    () => parse("", { ...pg, encoding: "utf8mb4" }),
    /server encoding/,
  );
  for (const divPrecisionIncrement of [-1, 31, 0.5])
    assert.throws(
      () => parse("", { ...my, divPrecisionIncrement }),
      /divPrecisionIncrement/,
    );
  assert.doesNotThrow(() => parse("", { ...my, divPrecisionIncrement: 30 }));
  const target = { ...my, sqlMode: [" traditional ", "ANSI_QUOTES"] };
  assert.equal(
    validateSchema('create table "sample"(n varchar(16384))', target).valid,
    false,
  );
  const extra = { ...pg, collations: ["regional_nocase"] };
  assert.ok(
    getCollations(extra).some(
      (c) => c.name === "regional_nocase" && c.encoding === undefined,
    ),
  );
  assert.ok(!getCollations(pg).some((c) => c.name === "regional_nocase"));
});

test("MySQL ENUM and SET require one literal per member", () => {
  const ddl =
    "CREATE TABLE states(level ENUM('one','two','th''ree') CHARACTER SET latin1)";
  const parsed = parse(ddl, my);
  assert.deepEqual(parsed[0].columns[0].dataType.arguments, [
    "'one'",
    "'two'",
    "'th''ree'",
  ]);
  assert.deepEqual(
    parse(generate(parsed, my), my)[0].columns[0].dataType.arguments,
    parsed[0].columns[0].dataType.arguments,
  );
  for (const sql of [
    "CREATE TABLE t(a enum(_utf8mb4'one','two'))",
    "CREATE TABLE t(a set(_latin1 'one','two'))",
    "CREATE TABLE t(a enum('on' 'e','two'))",
    "CREATE TABLE t(a NATIONAL",
    "CREATE TABLE t(a enum(bad))",
    "CREATE TABLE t(a double(8))",
  ])
    assert.throws(() => parse(sql, my), SqlSyntaxError);
});

test("PostgreSQL quoted type names, hidden schemas and conflicting plugins", () => {
  const token = { name: "token" };
  const auth = { extension: "auth", types: [token] };
  const hidden = {
    extension: "secret",
    schema: "private",
    types: [{ ...token, visible: false }],
  };
  const target = {
    ...pg,
    extensions: ["auth", "secret"],
    plugins: [auth, hidden],
  };
  const [t] = parse(
    'CREATE TABLE t(f "INTEGER",g integer,h public.token,i private.token, j token)',
    target,
  );
  assert.equal(t.columns[0].dataType.builtIn, false);
  assert.equal(t.columns[1].dataType.builtIn, true);
  assert.deepEqual(
    t.columns.slice(2).map((c) => c.dataType.extension),
    ["auth", "secret", "auth"],
  );
  assert.throws(
    () =>
      getExtensionTypes({
        ...pg,
        plugins: [auth, { extension: "another", types: [token] }],
      }),
    /Conflicting extension type/,
  );
});

test("SQL dollar quoting, variadic JSON keys, optional arguments and MySQL escape decoding", () => {
  const tagged = parseExpression("doc @? $path$$.items[0]$path$", pg);
  assert.equal(tagged.jsonPaths[0].raw, "$.items[0]");
  const keys = parseExpression(
    "jsonb_extract_path_text(doc,'metadata','a,b','0')",
    pg,
  );
  assert.deepEqual(keys.jsonPaths[0].segments.slice(1), [
    { kind: "Property", name: "metadata" },
    { kind: "Property", name: "a,b" },
    { kind: "KeyOrIndex", value: "0" },
  ]);
  const dynamic = parseExpression("json_extract_path(doc,'root',key_col)", pg)
    .dynamicPaths[0];
  assert.equal(dynamic.count, 2);
  assert.deepEqual(
    resolveJsonPath(dynamic, ["root", "a,b"], pg)
      .segments.slice(1)
      .map((s) => s.name),
    ["root", "a,b"],
  );
  assert.equal(parseExpression("JSON_LENGTH(doc)", my).jsonPaths, undefined);
  assert.equal(
    parseExpression(String.raw`JSON_EXTRACT(doc,'$.\path\t')`, my).jsonPaths[0]
      .raw,
    "$.path\t",
  );
});

test("runtime PostgreSQL array paths reject NULL elements and malformed or nontext keys", () => {
  const path = parseExpression("doc #> $1", pg).dynamicPaths[0];
  const keys = (text) => resolveJsonPath(path, text, pg).segments.slice(1);
  assert.deepEqual(keys('{"NULL","a,b",-2}'), [
    { kind: "Property", name: "NULL" },
    { kind: "Property", name: "a,b" },
    { kind: "KeyOrIndex", value: "-2" },
  ]);
  for (const bad of [
    "{NULL}",
    "{a}suffix}",
    "{x,,y}",
    "{x,}",
    "{x,  }",
    "missing",
    1,
    [1],
    ["a", null],
  ])
    assert.throws(() => keys(bad), TypeError);
  assert.deepEqual(keys("{}"), []);
  assert.deepEqual(keys("{ }"), []);
  assert.deepEqual(parseExpression("doc #> '{}'", pg).jsonPaths[0].segments, [
    { kind: "Root" },
  ]);
});
