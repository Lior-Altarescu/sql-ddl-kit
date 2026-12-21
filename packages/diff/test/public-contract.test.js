import assert from "node:assert/strict";
import test from "node:test";
import { DDLKit } from "sql-ddl-kit";
import { diff, diffSchemas, SchemaDiff } from "sql-ddl-kit-diff";

for (const [dialect, versions] of [
  ["mysql", ["8.4", "9.7", "26.7", "26.10"]],
  ["postgresql", ["18", "19"]],
]) {
  for (const version of versions)
    test(
      dialect +
        " " +
        version +
        " validates inputs and preserves the public diff contract",
      () => {
        const config = Object.freeze({ dialect, version });
        const kit = new DDLKit(config).use(diff);
        const client = new SchemaDiff(config);
        const source =
          "CREATE TABLE items(id INT PRIMARY KEY, label VARCHAR(32));";
        const desired = source.replace("32", "128");
        const model = kit.buildSchema(source);
        for (const invalid of [
          null,
          undefined,
          0,
          false,
          { sql: source },
          {
            format: "sql-ddl-kit-diff/v1",
            dialect,
            version: "0",
            schema: "public",
            sql: source,
          },
        ]) {
          for (const compare of [
            (a, b) => kit.diff(a, b),
            (a, b) => diffSchemas(a, b, config),
          ]) {
            assert.throws(
              () => compare(invalid, desired),
              /Unsupported snapshot/,
            );
            assert.throws(
              () => compare(source, invalid),
              /Unsupported snapshot/,
            );
          }
        }
        const plan = client.compare(source, desired);
        assert.deepEqual(plan, kit.diff(model, desired));
        assert.deepEqual(plan, diffSchemas(source, desired, config));
        const change = plan.risk.changes[0];
        assert.equal(Object.hasOwn(change, "algorithm"), dialect === "mysql");
        assert.equal(
          Object.hasOwn(change, "table_rewrite"),
          dialect === "postgresql",
        );
        assert.ok(Object.hasOwn(change, "table_locks"));
        // Mutating a previous result must never corrupt the frozen prepared model.
        change.table[0] = "another_table";
        change.reasons.length = 0;
        assert.deepEqual(
          kit.diff(model, desired),
          client.compare(source, desired),
        );
      },
    );
}
