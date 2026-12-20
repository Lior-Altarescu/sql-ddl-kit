import test from "node:test";
import assert from "node:assert/strict";
import { DDLKit } from "sql-ddl-kit";
import { jsonSchema, generateJsonSchema } from "sql-ddl-kit-json-schema";
for (const dialect of ["mysql", "postgresql"])
  test(dialect + " JSON plugin accepts SQL and prepared models", () => {
    const kit = new DDLKit({ dialect }).use(jsonSchema);
    const sql = "CREATE TABLE t(id INT PRIMARY KEY, payload JSON);";
    const model = kit.buildSchema(sql);
    assert.deepEqual(kit.jsonSchema(sql), generateJsonSchema(sql, { dialect }));
    assert.deepEqual(
      kit.jsonSchema(model, { mode: "insert" }),
      generateJsonSchema(sql, { dialect, mode: "insert" }),
    );
    assert.equal(kit.jsonSchema(model).indexes, model.indexes);
  });

test("MySQL 8.4 uses the same generated JSON hash model for reads and inserts", () => {
  const config = { dialect: "mysql", version: "8.4" };
  const kit = new DDLKit(config).use(jsonSchema);
  const ddl = `CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    metadata JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (SHA2(LOWER(metadata ->> '$.path'), 256)) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  ) ENGINE=InnoDB;`;
  const model = kit.buildSchema(ddl);
  const insert = kit.jsonSchema(model, { mode: "insert" });
  assert.deepEqual(
    insert,
    generateJsonSchema(ddl, { ...config, mode: "insert" }),
  );
  assert.deepEqual(Object.entries(insert.schemas.editions.properties), [
    ["metadata", true],
  ]);
  assert.deepEqual(insert.schemas.editions.required, ["metadata"]);
  assert.ok(kit.jsonSchema(model).schemas.editions.properties.edition_code);
});
