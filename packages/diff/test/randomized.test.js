import { pairs } from "./seeded-pairs.js";
import assert from "node:assert/strict";
import test from "node:test";
import { compareSchemas, previewDDL, planMigration } from "../dist/analysis.js";
// A fixed seed makes every failure reproducible, including quoted names and defaults.
for (const dialect of ["mysql", "postgresql"])
  test(dialect + " 1000 seeded migration pairs", () => {
    const target = { dialect };
    for (const { source, destination, size, width } of pairs(dialect)) {
      const plan = planMigration(source, destination, target);
      assert.ok(plan.changes.length > 0);
      if (width < size)
        assert.ok(
          plan.changes.some((c) => ["high", "critical"].includes(c.risk.level)),
        );
      const sql = previewDDL(source, destination, target);
      assert.deepEqual(compareSchemas(source + sql, destination, target), []);
      assert.equal(previewDDL(source + sql, destination, target), "");
    }
  });
