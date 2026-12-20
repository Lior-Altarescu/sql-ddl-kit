import test from "node:test";
import assert from "node:assert/strict";
import {
  JSONSchemaGenerator,
  generateJsonSchema,
} from "sql-ddl-kit-json-schema";

for (const [dialect, versions] of [
  ["mysql", ["8.4", "9.7", "26.7", "26.10"]],
  ["postgresql", ["18", "19"]],
]) {
  for (const version of versions) {
    test(
      dialect +
        " " +
        version +
        " standalone generation shares the parser and isolates options",
      () => {
        const config = { dialect, version };
        const generator = new JSONSchemaGenerator(config);
        config.dialect = "invalid";
        const sql =
          "CREATE TABLE contacts(id INT PRIMARY KEY, email VARCHAR(80) NOT NULL); ALTER TABLE contacts ADD COLUMN score INT DEFAULT 1;";
        for (const options of [
          { mode: "insert" },
          { mode: "update", draft: "7" },
          undefined,
        ]) {
          const result = generator.generate(sql, options);
          assert.deepEqual(
            result,
            generateJsonSchema(sql, { dialect, version, ...options }),
          );
          assert.ok(result.schemas.contacts.properties.score);
        }
        assert.throws(() => generator.generate("CREATE TABLE invalid("));
        assert.ok(generator.generate(sql).schemas.contacts);
      },
    );
  }
}
test("Standalone generator validates the database version", () => {
  assert.throws(
    () => new JSONSchemaGenerator({ dialect: "postgresql", version: "8.4" }),
  );
});
