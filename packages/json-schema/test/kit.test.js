import test from "node:test";
import assert from "node:assert/strict";
import { DDLKit } from "sql-ddl-kit";
import {
  jsonSchema,
  generateJsonSchema,
  JSONSchemaGenerator,
  fromSchema,
} from "sql-ddl-kit-json-schema";
for (const dialect of ["mysql", "postgresql"])
  test(dialect + " JSON plugin accepts SQL and prepared models", () => {
    const kit = new DDLKit({ dialect }).use(jsonSchema);
    const sql = "CREATE TABLE t(id INT PRIMARY KEY, payload JSON);";
    const model = kit.buildSchema(sql);
    assert.deepEqual(kit.jsonSchema(sql), generateJsonSchema(sql, { dialect }));
    assert.deepEqual(
      kit.jsonSchema(model),
      generateJsonSchema(sql, { dialect }),
    );
    assert.equal(kit.jsonSchema(model).indexes, model.indexes);
  });

test("MySQL 8.4 uses the same generated JSON hash model for SQL and prepared inputs", () => {
  const config = { dialect: "mysql", version: "8.4" };
  const kit = new DDLKit(config).use(jsonSchema);
  const ddl = `CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    attributes JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (SHA2(LOWER(attributes ->> '$.format'), 256)) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  ) ENGINE=InnoDB;`;
  const model = kit.buildSchema(ddl);
  const rows = kit.jsonSchema(model);
  assert.deepEqual(rows, generateJsonSchema(ddl, config));
  const row = rows.schemas.editions;
  assert.equal(row.properties.attributes, true);
  assert.deepEqual(row.required, ["id", "attributes", "edition_code"]);
  assert.equal(row.properties.edition_code.readOnly, true);
});

test("removed write options fail across every entry point", () => {
  const config = { dialect: "mysql", version: "8.4" };
  const sql = "CREATE TABLE t(id INT AUTO_INCREMENT PRIMARY KEY, label TEXT);";
  const kit = new DDLKit(config).use(jsonSchema);
  const model = kit.buildSchema(sql);
  const generator = new JSONSchemaGenerator(config);
  for (const option of [
    { mode: "insert" },
    { mode: "select" },
    { mode: "update" },
    { includeIdentity: false },
    { includeIdentity: true },
  ]) {
    const error = new RegExp(
      "Removed JSON Schema option " + Object.keys(option)[0],
    );
    assert.throws(() => generator.generate(sql, option), error);
    assert.throws(() => kit.jsonSchema(model, option), error);
    assert.throws(
      () => generateJsonSchema(sql, { ...config, ...option }),
      error,
    );
    assert.throws(() => fromSchema(model, { ...config, ...option }), error);
  }
  assert.deepEqual(generator.generate(sql).schemas.t.required, ["id", "label"]);
});
