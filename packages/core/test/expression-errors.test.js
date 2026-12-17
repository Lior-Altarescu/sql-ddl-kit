import assert from "node:assert/strict";
import test from "node:test";
import { parse, SqlSyntaxError } from "../dist/index.js";

for (const dialect of ["mysql", "postgresql"]) {
  test(
    dialect + " reports missing generated operands at the offending token",
    () => {
      const target = { dialect, version: dialect === "mysql" ? "9.7" : "18" };
      const prefix = "CREATE TABLE t (a int,\n b int GENERATED ALWAYS AS (";
      for (const [before, after] of [
        ["", ""],
        ["a + ", ""],
        ["ABS(a,", ")"],
        ["CASE WHEN ", "THEN THEN a ELSE 0 END"],
        ...["WHEN", "THEN", "ELSE", "SELECT", "FROM", "WHERE"].map((word) => [
          "",
          word,
        ]),
      ]) {
        const sql = prefix + before + after + ") STORED)";
        const offset = prefix.length + before.length;
        assert.throws(
          () => parse(sql, target),
          (error) => {
            assert.ok(error instanceof SqlSyntaxError);
            assert.match(error.message, /^Expected expression at /);
            assert.deepEqual(error.position, {
              offset,
              line: 2,
              column: offset - prefix.indexOf("\n"),
            });
            return true;
          },
          sql,
        );
      }
      const quoted = dialect === "mysql" ? "`when`" : '"when"';
      parse(
        `CREATE TABLE t (${quoted} int, b int GENERATED ALWAYS AS (CASE WHEN ${quoted} > 0 THEN ${quoted} ELSE 0 END) STORED)`,
        target,
      );
    },
  );
}
