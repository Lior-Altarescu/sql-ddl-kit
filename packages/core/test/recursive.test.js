import test from "node:test";
import assert from "node:assert/strict";
import { parseExpression, validateSchema } from "../dist/index.js";
import { expressionTargets } from "./expression-targets.js";
import { traversals, invalid, render } from "./recursive-cases.js";
for (const db of expressionTargets) {
  test(db.dialect + " " + db.version + " recursive query traversal", () => {
    for (const sql of invalid)
      assert.throws(() => parseExpression(sql, db), sql);
    if (db.dialect === "mysql") {
      for (const sql of traversals)
        assert.throws(() => parseExpression(sql, db), sql);
      return;
    }
    for (const sql of traversals) {
      const ast = parseExpression(sql, db);
      const generated = parseExpression(render(sql, db), db);
      assert.equal(
        generated.left.ctes[0].search?.sequence,
        ast.ctes[0].search?.sequence,
      );
      assert.equal(generated.left.ctes[0].cycle?.mark, ast.ctes[0].cycle?.mark);
      assert.equal(
        validateSchema(
          "CREATE TABLE t(n int,CHECK(" + sql + " IS NOT NULL))",
          db,
        ).valid,
        false,
      );
    }
  });
}
