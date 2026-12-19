import assert from "node:assert/strict";
import test from "node:test";
import { compareSchemas, previewDDL, planMigration } from "../dist/analysis.js";
// A fixed seed makes every failure reproducible, including quoted names and defaults.
for (const dialect of ["mysql", "postgresql"])
  test(dialect + " 1000 seeded migration pairs", () => {
    let seed = 0xc0ffee;
    const rand = (n) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
    const target = { dialect },
      q = dialect === "mysql" ? "`" : '"';
    for (let i = 0; i < 1000; i++) {
      const name =
        q + ["key", "a.b", "col " + i, "order", "x" + q + q + "y"][rand(5)] + q;
      const size = rand(100) + 10;
      const source =
        "CREATE TABLE r(id INT PRIMARY KEY, " +
        name +
        " VARCHAR(" +
        size +
        "), amount INT);";
      const width = rand(2) ? size + 3 : size - 2;
      const destination =
        "CREATE TABLE r(id INTEGER PRIMARY KEY, " +
        name +
        " VARCHAR(" +
        width +
        "), amount INT" +
        (rand(2) ? " NOT NULL" : "") +
        (rand(2) ? " DEFAULT " + rand(9) : "") +
        (rand(2) ? ", note TEXT" : "") +
        ");" +
        (rand(2)
          ? "CREATE INDEX ix ON r(" + name + (rand(2) ? ",amount" : "") + ");"
          : "");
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
