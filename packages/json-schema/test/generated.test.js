import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { DDLKit } from "sql-ddl-kit";
import { jsonSchema, generateJsonSchema } from "../dist/index.js";

for (const dialect of ["mysql", "postgresql"]) {
  test(dialect + " expression annotations are opt-in and read-only", () => {
    const kit = new DDLKit({ dialect }).use(jsonSchema);
    const sourceSql = "COALESCE(price, 0) + tax + price";
    const model = kit.buildSchema(
      "create table products(price int, tax int, total int generated always as (" +
        sourceSql +
        ") stored)",
    );
    const options = { includeGeneratedExpressions: true };
    for (const [draft, Validator] of [
      ["7", Ajv],
      ["2020-12", Ajv2020],
    ]) {
      const original = kit.jsonSchema(model, { draft }).schemas.products;
      const doc = kit.jsonSchema(model, { ...options, draft }).schemas.products;
      const annotation = doc.properties.total["x-sql-generated"];
      assert.deepEqual(annotation, {
        sourceSql,
        storage: "stored",
        dependencies: ["price", "tax"],
      });
      assert.equal(doc.properties.total.readOnly, true);
      const validate = new Validator({ strict: true })
        .addKeyword("x-sql-generated")
        .compile(doc);
      assert.ok(validate({ price: 1, tax: 2, total: 4 }));
      delete doc.properties.total["x-sql-generated"];
      assert.deepEqual(doc, original);
    }
    for (const mode of ["insert", "update"])
      assert.deepEqual(
        kit.jsonSchema(model, { ...options, mode }),
        kit.jsonSchema(model, { mode }),
      );
  });
}
test("MySQL annotations follow direct references through JSON paths, preserving case", () => {
  const {
    schemas: {
      t: { properties: p },
    },
  } = generateJsonSchema(
    `create table t(doc JSON, v int as (JSON_LENGTH(DOC)) virtual, w int as (v + 1) stored, c int as (5), a varchar(12) as (doc ->> '$.name'))`,
    { dialect: "mysql", includeGeneratedExpressions: true },
  );
  assert.deepEqual(p.v["x-sql-generated"].dependencies, ["doc"]);
  assert.deepEqual(p.w["x-sql-generated"].dependencies, ["v"]);
  assert.deepEqual(p.a["x-sql-generated"].dependencies, ["doc"]);
  assert.deepEqual(p.c["x-sql-generated"], {
    sourceSql: "5",
    storage: null,
    dependencies: [],
  });
});
test("Column renames affect dependencies and preserve source text", () => {
  const {
    schemas: {
      t: { properties: p },
    },
  } = generateJsonSchema(
    "create table t(x int, y int generated always as (x + 1) stored);alter table t rename column x to z",
    { dialect: "postgresql", includeGeneratedExpressions: true },
  );
  assert.deepEqual(p.y["x-sql-generated"], {
    sourceSql: "x + 1",
    storage: "stored",
    dependencies: ["z"],
  });
});
