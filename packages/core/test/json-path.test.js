import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parse,
  generate,
  parseExpression,
  parseJsonPath,
  resolveJsonPath,
  buildSchema,
} from "../dist/index.js";
const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
test("quoted keys, recursive descent, offsets and wildcards", () => {
  assert.deepEqual(parseJsonPath('$.files[0]."a.b".code', mysql).segments, [
    { kind: "Root" },
    { kind: "Property", name: "files" },
    { kind: "ArrayIndex", index: 0 },
    { kind: "Property", name: "a.b" },
    { kind: "Property", name: "code" },
  ]);
  for (const [target, raw] of [
    [mysql, "$**.a[last - 2].*[*]"],
    [pg, "strict $.**.a[last - 2].*[*]"],
  ]) {
    const steps = parseJsonPath(raw, target).segments;
    assert.equal(steps[1].kind, "Recursive");
    assert.equal(steps[3].offset, 2);
    assert.deepEqual(
      steps.slice(4).map((s) => s.on),
      ["object", "array"],
    );
  }
  for (const bad of ["x", "$.", "$[-1]", "$[0", "$**", '$."bad'])
    assert.throws(() => parseJsonPath(bad, mysql), SyntaxError);
});
test("SQL path arguments are distinct from ordinary string values", () => {
  const e = parseExpression(
    "JSON_SET(j, '$.a', '$.value', '$.b', JSON_EXTRACT(k, '$.nested'))",
    mysql,
  );
  assert.deepEqual(
    e.jsonPaths.map((p) => p.raw),
    ["$.a", "$.b"],
  );
  assert.equal(e.args[4].jsonPaths[0].raw, "$.nested");
  assert.equal(
    parseExpression("j ->> _utf8mb4'$.code'", mysql).jsonPaths[0].segments[1]
      .name,
    "code",
  );
  for (const [target, sql] of [
    [mysql, "JSON_EXTRACT(j, ?)"],
    [pg, "j #>> $1::text[]"],
    [pg, "j @? '$.a ? (@ > )'"],
    [pg, "arr[2]"],
    [mysql, "lower('$.code')"],
  ])
    assert.equal(parseExpression(sql, target).jsonPaths, undefined);
});
test("postgres text keys, integer steps and text array ambiguity", () => {
  const expr = (sql) => parseExpression(sql, pg).jsonPaths[0].segments.at(-1);
  assert.deepEqual(expr("j -> 'a.b'"), { kind: "Property", name: "a.b" });
  assert.deepEqual(expr("j -> -1"), { kind: "ArrayIndex", index: -1 });
  assert.deepEqual(expr("j -> '0'"), { kind: "Property", name: "0" });
  assert.deepEqual(expr("j #>> '{a,0}'"), { kind: "KeyOrIndex", value: "0" });
  assert.equal(expr(`j #>> '{a,"b,c"}'`).name, "b,c");
  assert.equal(expr("j #>> ARRAY['a','b']::text[]").name, "b");
  assert.equal(expr("j @? '$.files[*].name'").name, "name");
});
for (const target of [mysql, pg])
  test(
    target.dialect +
      " generated column, index, roundtrip and reverse traversal",
    () => {
      const sql = readFileSync(
        "test/complex/path-" + target.dialect + ".sql",
        "utf8",
      );
      const g = buildSchema(sql, target).dependencyGraph;
      const source = g.column("editions", "attributes"),
        chain = g.dependentsOf(source.id);
      assert.equal(chain[0].path.segments[1].name, "format");
      assert.deepEqual(
        chain.slice(-2).map((n) => n.name),
        ["edition_code", "idx_edition_code"],
      );
      assert.deepEqual(
        g.dependenciesOf(chain.at(-1).id),
        [source, ...chain.slice(0, -1)].reverse(),
      );
      assert.deepEqual(
        JSON.parse(
          JSON.stringify(
            buildSchema(generate(parse(sql, target), target), target)
              .dependencyGraph,
          ),
        ),
        JSON.parse(JSON.stringify(g)),
      );
    },
  );
test("schema replay updates path sources, checks, partial indexes and views", () => {
  const g = buildSchema(
    `CREATE TABLE t(j jsonb, active boolean, CHECK ((j ->> 'a') IS NOT NULL));
CREATE INDEX by_name ON t ((lower(j -> 'info' ->> 'name'))) WHERE active;
CREATE VIEW v AS SELECT j FROM t;
ALTER TABLE t RENAME COLUMN j TO data;`,
    pg,
  ).dependencyGraph;
  assert.equal(g.column("t", "j"), undefined);
  const affected = g.dependentsOf(g.column("t", "data").id);
  assert.deepEqual(
    affected
      .filter((n) => n.kind === "JsonPath")
      .map((n) => n.name)
      .sort(),
    ["a", "info", "name"],
  );
  assert.ok(affected.some((n) => n.kind === "View"));
  assert.ok(affected.some((n) => n.kind === "Check"));
  assert.deepEqual(
    g.dependentsOf(g.column("t", "active").id).map((n) => n.name),
    ["by_name"],
  );
  assert.deepEqual(
    g
      .dependentsOf(affected.find((n) => n.name === "info").id)
      .map((n) => n.name),
    ["name", "lower", "by_name"],
  );
});
test("multipath calls share the source, dynamic keys retain both inputs", () => {
  const g = buildSchema(
    "CREATE TABLE t(j JSON,k VARCHAR(30), x JSON AS (JSON_EXTRACT(JSON_EXTRACT(j,'$.a','$.b'),'$[0]','$[1]',k)));",
    mysql,
  ).dependencyGraph;
  assert.equal(g.nodes.filter((n) => n.kind === "Call").length, 2);
  assert.deepEqual(
    g.dependentsOf(g.column("t", "k").id).map((n) => n.name),
    ["dynamic path", "JSON_EXTRACT", "x"],
  );
  assert.equal(
    g.dependentsOf(g.column("t", "j").id).filter((n) => n.kind === "JsonPath")
      .length,
    4,
  );
});
test("graph construction preserves the SQL arguments of JSON functions", () => {
  const db = buildSchema(
    "CREATE TABLE t(j JSON, x JSON AS (JSON_EXTRACT(j,'$.a','$.b')));",
    mysql,
  );
  const tree = db.tables[0].columns[1].constraints[0].tree;
  assert.equal(tree.args.length, 3);
  assert.deepEqual(tree.args[0].name, ["j"]);
});
test("inclusive ranges and dialect-specific path syntax", () => {
  for (const target of [mysql, pg]) {
    const step = parseJsonPath("$.nums[1 to last - 1]", target).segments.at(-1);
    assert.deepEqual(step, {
      kind: "Range",
      from: { kind: "ArrayIndex", index: 1 },
      to: { kind: "FromEnd", offset: 1 },
    });
  }
  const selection = parseJsonPath("$.nums[0, 2 to last]", pg).segments.at(-1);
  assert.equal(selection.items[1].kind, "Range");
  for (const raw of ["$.a[1 + 2]", "$.a[1,2]", "$.a ? (@ > 0)", "$.a * 5"])
    assert.throws(() => parseJsonPath(raw, mysql), SyntaxError);
  for (const raw of [
    "$.a[0 to ]",
    "$.a ? (@.x > )",
    "$.a ? (@ == 0",
    "$.a[1,,2]",
    "$" + "[0".repeat(200),
  ])
    assert.throws(() => parseJsonPath(raw, pg), SyntaxError);
});
test("filter, current item, variables, SQL/JSON arithmetic precedence", () => {
  const path = parseJsonPath(
    "strict $.items[*] ? (@.price * 2 >= $min && @.price < 10).price",
    pg,
  );
  assert.equal(path.mode, "strict");
  const p = path.segments[3].predicate;
  assert.equal(p.operator, "&&");
  assert.equal(p.left.operator, ">=");
  assert.equal(p.left.left.operator, "*");
  assert.deepEqual(p.left.left.left.segments, [
    { kind: "Current" },
    { kind: "Property", name: "price" },
  ]);
  assert.equal(p.left.right.segments[0].name, "min");
  const root = parseJsonPath("$.nums[1 + 1] * 3 + 1", pg).expression;
  assert.equal(root.operator, "+");
  assert.equal(root.left.operator, "*");
  assert.equal(root.left.left.segments.at(-1).expression.operator, "+");
  assert.equal(
    parseJsonPath('$.name ? (@ like_regex "^a" flag "i")', pg).segments.at(-1)
      .predicate.flags,
    "i",
  );
  assert.equal(
    parseJsonPath("$.a.size() > 0", pg).expression.left.segments.at(-1).kind,
    "Method",
  );
});
test("parameterized paths resolve at runtime without guessing SQL values", () => {
  for (const [target, sql] of [
    [mysql, "JSON_EXTRACT(j, ?)"],
    [pg, "jsonb_path_query_first(j,$1::jsonpath)"],
  ]) {
    const e = parseExpression(sql, target);
    assert.equal(e.dynamicPaths[0].argument, 1);
    assert.deepEqual(
      resolveJsonPath(e.dynamicPaths[0], "$.a[2]", target),
      parseJsonPath("$.a[2]", target),
    );
    assert.equal(e.jsonPaths, undefined);
  }
  const key = parseExpression("j ->> k", pg).dynamicPaths[0];
  assert.equal(resolveJsonPath(key, "a.b", pg).segments.length, 2);
  assert.equal(resolveJsonPath(key, 0, pg).segments[1].kind, "ArrayIndex");
  const keys = parseExpression("j #>> ARRAY['files', k]", pg).dynamicPaths[0];
  assert.equal(
    resolveJsonPath(keys, ["files", "0"], pg).segments[2].kind,
    "KeyOrIndex",
  );
  const e = parseExpression("JSON_SET(j, '$.a', v, CONCAT('$.', k), 1)", mysql);
  assert.equal(e.dynamicPaths[0].argument, 3);
  assert.equal(e.jsonPaths.length, 1);
});

for (const target of [mysql, pg]) {
  test(
    target.dialect + " standalone JSON paths enforce length and token limits",
    () => {
      const limits = { ...target, maxInputLength: 3, maxTokens: 3 };
      assert.equal(parseJsonPath("$.a", limits).segments.length, 2);
      assert.throws(() => parseJsonPath("$.ab", limits), /length limit/);
      assert.throws(
        () => parseJsonPath("$.a", { ...target, maxTokens: 2 }),
        /token limit/,
      );
      assert.throws(
        () => parseJsonPath("$", { ...target, maxTokens: -1 }),
        RangeError,
      );
      assert.throws(
        () => parseJsonPath(" ".repeat(1_048_576) + "$", target),
        /length limit/,
      );
      const keys = { kind: "DynamicJsonPath", format: "keys", argument: 1 };
      assert.throws(
        () => resolveJsonPath(keys, ["aa", "bb"], limits),
        /length limit/,
      );
      assert.throws(
        () => resolveJsonPath(keys, ["a", "b", "c", "d"], limits),
        /token limit/,
      );
      assert.throws(
        () => resolveJsonPath(keys, "{a,b}", { ...target, maxTokens: 1 }),
        /token limit/,
      );
      assert.throws(() => resolveJsonPath(keys, [null], limits), TypeError);
      assert.equal(
        resolveJsonPath(keys, ["aa", "b"], limits).segments.length,
        3,
      );
    },
  );
}

test("quoted path tokens and text array keys preserve escaped delimiters", () => {
  const keys = { kind: "DynamicJsonPath", format: "keys", argument: 1 };
  const parsed = resolveJsonPath(keys, '{"a\\"b",c\\,d,""}', pg);
  assert.deepEqual(
    parsed.segments.slice(1).map((s) => s.name),
    ['a"b', "c,d", ""],
  );
  assert.equal(parseJsonPath('$."a\\"b"', mysql).segments[1].name, 'a"b');
  assert.throws(() => resolveJsonPath(keys, '{"unfinished}', pg), TypeError);
  assert.throws(() => resolveJsonPath(keys, '{"a"x}', pg), TypeError);
  assert.throws(() => parseJsonPath("$.#", pg), SyntaxError);
  assert.throws(() => parseJsonPath("$[01]", pg), SyntaxError);
  assert.throws(() => parseJsonPath('$."unfinished', pg), SyntaxError);
});
