import assert from "node:assert/strict";
import test from "node:test";
import { validateSchema } from "../dist/index.js";

for (const [dialect, column] of [
  ["postgresql", "xmin"],
  ["mysql", "DB_TRX_ID"],
]) {
  test(dialect + " identifies reserved system columns after replay", () => {
    const sql =
      "CREATE TABLE recs (id INT); ALTER TABLE recs ADD COLUMN " +
      column +
      " INT;";
    const result = validateSchema(sql, { dialect });
    assert.equal(result.valid, false);
    const [issue] = result.diagnostics;
    assert.equal(issue.code, "RESERVED_SYSTEM_COLUMN");
    assert.equal(issue.table, "recs");
    assert.equal(issue.column, column);
    assert.equal(
      sql.slice(issue.start.offset, issue.end.offset),
      column + " INT",
    );
  });
}
