import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonPath, parseExpression } from "../dist/index.js";
import { pathSyntax } from "./paths/syntax.js";

for (const dialect of ["mysql", "postgresql"]) {
  test(dialect + " JSON path syntax agrees with database fixtures", () => {
    const target = { dialect };
    const pg = dialect === "postgresql";
    const { valid, invalid } = pathSyntax(pg);
    for (const raw of valid) {
      assert.equal(parseJsonPath(raw, target).raw, raw);
    }
    for (const raw of invalid) {
      assert.throws(() => parseJsonPath(raw, target), SyntaxError, raw);
      // An unsupported literal must not create a spurious dependency.
      const sql = pg ? `j @? '${raw}'` : `JSON_EXTRACT(j, '${raw}')`;
      assert.equal(parseExpression(sql, target).jsonPaths, undefined, raw);
    }
  });
}
