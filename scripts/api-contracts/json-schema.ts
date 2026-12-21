import { DDLKit } from "sql-ddl-kit";
import {
  jsonSchema,
  JSONSchemaGenerator,
  generateJsonSchema,
  fromSchema,
  type Result,
} from "sql-ddl-kit-json-schema";

const kit = new DDLKit({ dialect: "mysql", version: "8.4" }).use(jsonSchema);
const sql = "CREATE TABLE docs(id INT PRIMARY KEY, metadata JSON)";
const model = kit.buildSchema(sql);
const result: Result = kit.jsonSchema(model);
const expected: Result = generateJsonSchema(sql, kit.config);
const generator = new JSONSchemaGenerator(kit.config);
const standalone: Result = generator.generate(sql);
if (
  JSON.stringify(standalone) !== JSON.stringify(expected) ||
  !result.schemas.docs ||
  JSON.stringify(result) !== JSON.stringify(expected) ||
  JSON.stringify(result) !== JSON.stringify(fromSchema(model, kit.config)) ||
  "diff" in kit
)
  throw Error("Isolated JSON Schema failed");

function invalidCalls() {
  // @ts-expect-error operation options cannot change dialect
  generator.generate(sql, { dialect: "postgresql" });
  // @ts-expect-error engine/version mismatch
  new JSONSchemaGenerator({ dialect: "postgresql", version: "8.4" });
  // @ts-expect-error diff is absent
  kit.diff(model, model);
  // @ts-expect-error operation modes were removed
  kit.jsonSchema(model, { mode: "insert" });
  // @ts-expect-error identity fields always appear in row schemas
  generator.generate(sql, { includeIdentity: false });
}

export type {
  Options,
  JsonSchema,
  Diagnostic,
  Document,
  JsonSchemaOptions,
} from "sql-ddl-kit-json-schema";
