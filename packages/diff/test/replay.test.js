import assert from "node:assert/strict";
import test from "node:test";
import { compareSchemas, planMigration, previewDDL } from "../dist/analysis.js";
for (const dialect of ["mysql", "postgresql"]) {
  const target = { dialect };
  test(
    dialect +
      " deterministic replay, idempotency and reversals across 100 histories",
    () => {
      for (let i = 0; i < 100; i++) {
        const ident = dialect === "mysql" ? "`" : '"';
        const column = ident + "Order." + i + ident;
        const base = "CREATE TABLE nodes(id INT PRIMARY KEY);";
        const size = (i % 32) + 5;
        const cols = [
          column + " VARCHAR(" + size + ")",
          "qty DECIMAL(" + ((i % 10) + 3) + ",2)",
          "note TEXT",
          "enabled BOOLEAN",
        ].slice(0, (i % 4) + 1);
        const desired =
          "CREATE TABLE nodes(id INTEGER PRIMARY KEY," +
          cols.join(",") +
          ");CREATE INDEX ix_" +
          i +
          " ON nodes(" +
          column +
          ",id);";
        const sql = previewDDL(base, desired, target);
        assert.equal(previewDDL(base, desired, target), sql);
        assert.deepEqual(compareSchemas(base + sql, desired, target), []);
        assert.equal(previewDDL(base + sql, desired, target), "");
        assert.equal(
          planMigration(desired, base, target).summary.risk,
          "critical",
        );
        assert.deepEqual(
          compareSchemas(
            desired + previewDDL(desired, base, target),
            base,
            target,
          ),
          [],
        );
      }
    },
  );
  test(
    dialect +
      " generated JSON hash survives quoting and retains path sensitivity",
    () => {
      const sql =
        dialect === "mysql"
          ? "CREATE TABLE samples(id INT AUTO_INCREMENT PRIMARY KEY,attributes JSON NOT NULL, edition_code CHAR(64) GENERATED ALWAYS AS (SHA2(LOWER(attributes ->> '$.format'), 256)) VIRTUAL, INDEX idx_edition_code(edition_code));"
          : "CREATE TABLE samples(id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,attributes JSONB NOT NULL, edition_code TEXT GENERATED ALWAYS AS (md5(lower(attributes ->> 'format'))) STORED); CREATE INDEX idx_edition_code ON samples(edition_code);";
      const generated = previewDDL("", sql, target);
      assert.deepEqual(compareSchemas(generated, sql, target), []);
      const plan = planMigration(
        sql,
        sql.replace("format'", "binding'"),
        target,
      );
      assert.ok(plan.changes.length > 0);
      assert.deepEqual(
        plan.changes.map((c) => c.name),
        [["edition_code"]],
      );
    },
  );
}
