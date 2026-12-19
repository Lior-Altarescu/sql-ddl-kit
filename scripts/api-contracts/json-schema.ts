import { DDLKit } from "sql-ddl-kit";
import {
  jsonSchema,
  generateJsonSchema,
  fromSchema,
  type Result,
} from "sql-ddl-kit-json-schema";

const kit = new DDLKit({ dialect: "mysql", version: "9.7" }).use(jsonSchema);
const sql = "CREATE TABLE docs(id INT PRIMARY KEY, metadata JSON)";
const model = kit.buildSchema(sql);
const result: Result = kit.jsonSchema(model);
const expected: Result = generateJsonSchema(sql, kit.config);
if (
  !result.schemas.docs ||
  JSON.stringify(result) !== JSON.stringify(expected) ||
  JSON.stringify(result) !== JSON.stringify(fromSchema(model, kit.config)) ||
  "diff" in kit
)
  throw Error("Isolated JSON Schema failed");

function invalidCalls() {
  // @ts-expect-error diff is absent
  kit.diff(model, model);
  // @ts-expect-error unsupported operation
  kit.jsonSchema(model, { mode: "delete" });
}

export type {
  Options,
  JsonSchema,
  Diagnostic,
  Document,
  JsonSchemaOptions,
} from "sql-ddl-kit-json-schema";
