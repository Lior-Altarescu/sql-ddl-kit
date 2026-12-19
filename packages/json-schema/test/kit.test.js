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
