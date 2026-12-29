import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  generate,
  parse,
  parseExpression,
  parseJsonPath,
  SqlSyntaxError,
  tokenize,
} from "../dist/index.js";

for (const dialect of ["mysql", "postgresql"]) {
  const target = { dialect };
  test(
    dialect + " limits count the whole input and skip comment tokens",
    () => {
      const sql = "/* 😀 */ DROP TABLE t;\r\n-- end";
      const limits = { ...target, maxInputLength: sql.length, maxTokens: 4 };
      assert.equal(parse(sql, limits).length, 1);
      assert.deepEqual(
        tokenize("/* empty */", { ...target, maxTokens: 0 }),
        [],
      );
      assert.deepEqual(parse("", { ...target, maxInputLength: 0 }), []);
      assert.throws(() => parse(sql + " ", limits), {
        name: "SqlSyntaxError",
        message: /input length limit exceeded/,
        position: { line: 1, column: 1, offset: 0 },
      });
      const prefix = sql + "\r\n  ";
      assert.throws(
        () => parse(prefix + "DROP TABLE x", { ...target, maxTokens: 4 }),
        {
          name: "SqlSyntaxError",
          message: /token limit exceeded/,
          position: { line: 3, column: 3, offset: prefix.length },
        },
      );
      assert.throws(
        () => parseExpression("1 + '", { ...target, maxTokens: 2 }),
        /token limit/,
      );
      for (const limit of [
        -1,
        0.5,
        Infinity,
        Number.NaN,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        assert.throws(
          () => tokenize("", { ...target, maxTokens: limit }),
          /maxTokens/,
        );
        assert.throws(
          () => parse("", { ...target, maxInputLength: limit }),
          /maxInputLength/,
        );
      }
    },
  );

  test(
    dialect +
      " DDL truncations and token mutations preserve error positions or round-trip",
    () => {
      const sql = readFileSync(
        new URL(dialect + ".sql", import.meta.url),
        "utf8",
      );
      function check(input) {
        let ast;
        try {
          ast = parse(input, target);
        } catch (error) {
          assert.ok(error instanceof SqlSyntaxError);
          assert.ok(
            error.position.offset >= 0 && error.position.offset <= input.length,
          );
          return;
        }
        // A prefix or mutation can still be valid DDL.
        assert.equal(parse(generate(ast, target), target).length, ast.length);
      }
      for (const { start, end } of tokenize(sql, target)) {
        check(sql.slice(0, end.offset));
        for (const replacement of ["", ")", ",", "'", "\0", "/*"])
          check(
            sql.slice(0, start.offset) + replacement + sql.slice(end.offset),
          );
      }
      const empty = dialect === "mysql" ? "``" : '""';
      assert.throws(
        () => parse(`CREATE TABLE ${empty} (id int)`, target),
        /Empty identifier/,
      );
    },
  );

  test(
    dialect + " bounds expression tree depth independently of breadth",
    () => {
      const chain = "1" + "+1".repeat(150);
      assert.equal(parseExpression(chain, target).kind, "Binary");
      for (const expr of [
        chain + "+1",
        "1" + "+1".repeat(15000),
        "(".repeat(100) + "1" + "+1".repeat(80) + ")".repeat(100),
        ...(dialect === "postgresql"
          ? ["x" + "[1]".repeat(15000), "x" + "::int".repeat(15000)]
          : []),
      ]) {
        assert.throws(
          () => parse(`CREATE TABLE t (i int CHECK (${expr}))`, target),
          {
            name: "SqlSyntaxError",
            message: /Expression nesting limit exceeded/,
          },
        );
      }
      const wide = parseExpression(
        "coalesce(" + "1,".repeat(2000) + "2)",
        target,
      );
      assert.equal(wide.args.length, 2001);
    },
  );
}

test("PostgreSQL JSON path arrays scan malformed whitespace without backtracking", () => {
  const pg = { dialect: "postgresql" };
  const e = parseExpression(`doc #> '{${" ".repeat(50000)}{"}'`, pg);
  assert.equal(e.jsonPaths, undefined);
  assert.deepEqual(
    parseExpression(`doc #> '{  "a,b"  , c  }'`, pg).jsonPaths[0].segments,
    [
      { kind: "Root" },
      { kind: "Property", name: "a,b" },
      { kind: "Property", name: "c" },
    ],
  );
});

test("JSON path property lists remain flat and arithmetic depth is bounded", () => {
  const pg = { dialect: "postgresql" };
  assert.equal(
    parseJsonPath("$" + ".a".repeat(150000), pg).segments.length,
    150001,
  );
  for (const raw of [
    "$" + "+1".repeat(15000),
    "$" + " is unknown".repeat(101),
  ]) {
    assert.throws(() => parseJsonPath(raw, pg), SyntaxError);
  }
});

test("MySQL dynamic JSON paths preserve their positions in wide calls", () => {
  const target = { dialect: "mysql" };
  for (const [sql, positions] of [
    ["json_contains_path(doc,'all',p,q)", [2, 3]],
    ["json_set(doc,p,1,q,2)", [1, 3]],
    ["json_contains(doc,v,p)", [2]],
  ]) {
    assert.deepEqual(
      parseExpression(sql, target).dynamicPaths.map((p) => p.argument),
      positions,
    );
  }
  const wide = parseExpression(
    "json_extract(doc" + ",p".repeat(10000) + ")",
    target,
  );
  assert.equal(wide.dynamicPaths.length, 10000);
  assert.equal(wide.dynamicPaths.at(-1).argument, 10000);
});

test("SQL default input budget can be raised for trusted batch files", () => {
  const sql = " ".repeat(16_777_216) + "DROP TABLE t";
  for (const dialect of ["mysql", "postgresql"]) {
    assert.throws(() => parse(sql, { dialect }), /input length limit/);
    assert.equal(parse(sql, { dialect, maxInputLength: sql.length }).length, 1);
  }
});
