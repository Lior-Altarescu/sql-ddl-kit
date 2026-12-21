import { expressionTargets } from "./expression-targets.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseExpression,
  inferExpression,
  generate,
  parse,
} from "../dist/index.js";
for (const pg of expressionTargets.filter((t) => t.dialect === "postgresql")) {
  const opts = { columns: { a: "int[][]", lo: "int", hi: "int", j: "jsonb" } };
  test(
    "PostgreSQL " +
      pg.version +
      " slices keep bounds, omitted dimensions and casts",
    () => {
      for (const [expr, slice, n] of [
        ["a[lo:hi]", "both", 2],
        ["a[:hi]", "upper", 1],
        ["a[lo:]", "lower", 1],
        ["a[:]", "open", 0],
        ["a[lo::int:hi+1]", "both", 2],
      ]) {
        const tree = parseExpression(expr, pg);
        assert.equal(tree.slice, slice);
        assert.equal(tree.index.items.length, n);
        const ddl =
          "CREATE TABLE t(a int[][],lo int,hi int,b int[] generated always as (" +
          expr +
          ") stored)";
        const printed = generate(parse(ddl, pg), pg);
        assert.equal(generate(parse(printed, pg), pg), printed);
      }
      for (const expr of [
        "a[lo:missing]",
        "a[missing:hi]",
        "a[true:hi]",
        "a[1:hi::text]",
        "j[1:2]",
        "j['key'][:]",
      ])
        assert.equal(inferExpression(expr, pg, opts).valid, false, expr);
      for (const expr of [
        "a[:][2]",
        "a[2][:]",
        "a[lo::int:hi]",
        "a[lo:hi]",
        "a[:]",
        "(ARRAY[]::integer[])[:]",
        "array[[1,2],[3,4]]",
        "array[array[1],array[2]]",
      ]) {
        const result = inferExpression(expr, pg, opts);
        assert.equal(result.valid, true, expr);
        assert.equal(result.type, "integer[]", expr);
      }
      for (const expr of ["a[1][2]", "(array[[1,2],[3,4]])[1][2]", "(a[:])[1]"])
        assert.equal(inferExpression(expr, pg, opts).type, "integer");
    },
  );
  test(
    "PostgreSQL " +
      pg.version +
      " array constructors round-trip recursively and reject malformed nesting",
    () => {
      const ddl = "CREATE TABLE t(a int[][] DEFAULT ARRAY[[1,2],[3,4]])";
      const printed = generate(parse(ddl, pg), pg);
      assert.match(printed, /ARRAY\[\[1, 2\], \[3, 4\]\]/);
      assert.equal(generate(parse(printed, pg), pg), printed);
      for (const expr of [
        "array[[1],2]",
        "array[1,[2]]",
        "a[1:2:3]",
        "a[]",
        "array[1,2][1]",
        "array" + "[".repeat(160) + "1" + "]".repeat(160),
      ])
        assert.throws(() => parseExpression(expr, pg), expr);
      assert.throws(() => parseExpression("a[:]", { dialect: "mysql" }));
    },
  );
  test(
    "PostgreSQL " +
      pg.version +
      " empty and ragged arrays distinguish type errors and write-time failures",
    async () => {
      const { validateSchema } = await import("../dist/index.js");
      assert.equal(
        inferExpression("array[a,array[1]]", pg, opts).type,
        "integer[]",
      );
      for (const expr of [
        "array[]",
        "array[[],[1]]",
        "array[[[1]],[[1,2]]]",
        "array[[1],[1,2]]",
        "array['bad']::integer[]",
        "array[date '2024-01-01']::integer[]",
      ]) {
        assert.equal(inferExpression(expr, pg).valid, false, expr);
      }
      for (const expr of [
        "(array[])::integer[]",
        "array[[],[]]::integer[]",
        "array[[1],[2]]::integer[]",
        "array[null,1]::integer[]",
      ])
        assert.equal(inferExpression(expr, pg).valid, true, expr);
      for (const ddl of [
        "create table t(a int,b int[] generated always as (array[[a],[a,a]]) stored)",
        "create table t(b int[] default array[[1],[1,2]])",
        "create table t(a int,check(array[[1],[1,2]] is not null))",
      ]) {
        const r = validateSchema(ddl, pg);
        assert.equal(r.valid, null, ddl);
        assert.equal(r.diagnostics[0].code, "ARRAY_DIMENSION_MISMATCH");
      }
    },
  );
}
for (const pg of expressionTargets.filter((t) => t.dialect === "postgresql")) {
  test(
    "PostgreSQL " +
      pg.version +
      " constructor rank and variable subarray bounds",
    () => {
      for (const n of [6, 7]) {
        const text = "array" + "[".repeat(n) + "1" + "]".repeat(n);
        assert.equal(inferExpression(text, pg).valid, n === 6);
      }
      for (const expr of [
        "array[(array[1]),array[1,2]]",
        "array[array[1]::int[],array[2,3]]",
      ])
        assert.equal(
          inferExpression(expr, pg).diagnostics[0].code,
          "ARRAY_DIMENSION_MISMATCH",
        );
      for (const expr of ["array[a,b]", "array[array[1],b]"]) {
        const result = inferExpression(expr, pg, {
          columns: { a: "int[]", b: "int[]" },
        });
        assert.equal(result.valid, null);
        assert.equal(result.diagnostics[0].code, "UNRESOLVED_ARRAY_DIMENSIONS");
      }
    },
  );
}
