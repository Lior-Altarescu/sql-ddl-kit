import test from "node:test";
import assert from "node:assert/strict";
import { SchemaDiff, diffSchemas } from "sql-ddl-kit-diff";

for (const [dialect, versions] of [
  ["mysql", ["8.4", "9.7", "26.7", "26.10"]],
  ["postgresql", ["18", "19"]],
]) {
  for (const version of versions) {
    test(
      dialect +
        " " +
        version +
        " standalone comparison accepts raw SQL and isolates configuration",
      () => {
        const config = { dialect, version };
        const client = new SchemaDiff(config);
        config.dialect = "invalid";
        const current =
          "CREATE TABLE contacts(id INT PRIMARY KEY,email VARCHAR(80));";
        const desired = current + "CREATE INDEX ix_email ON contacts(email);";
        assert.deepEqual(
          client.compare(current, desired),
          diffSchemas(current, desired, { dialect, version }),
        );
        const renamed = current.replace("email", "email_address");
        const result = client.compare(current, renamed);
        assert.match(result.sql, /DROP COLUMN .email./);
        assert.match(result.sql, /ADD COLUMN .email_address./);
        assert.doesNotMatch(result.sql, /RENAME COLUMN/);
        assert.equal(result.risk.level, "critical");
        assert.equal(result.rollbackSQL, null);
        assert.equal(
          client.compare(current + result.sql, renamed).identical,
          true,
        );
        assert.equal(client.compare(current, current).identical, true);
        assert.throws(() => client.compare(current, "CREATE TABLE invalid("));
        assert.equal(client.compare(desired, desired).identical, true);
      },
    );
  }
}
test("Standalone comparison validates the database version", () => {
  assert.throws(() => new SchemaDiff({ dialect: "mysql", version: "19" }));
});

test("Standalone comparison never silently discards extra options", () => {
  const client = new SchemaDiff({ dialect: "mysql" });
  for (const input of [[""], [{}, ""], ["", null], ["", "", { renames: [] }]]) {
    assert.throws(() => client.compare(...input), /exactly two SQL strings/);
  }
});
