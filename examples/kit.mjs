// From the repository root, run npm run build:kit then node examples/kit.mjs
import { DDLKit } from "sql-ddl-kit";
import { jsonSchema } from "sql-ddl-kit-json-schema";
import { diff } from "sql-ddl-kit-diff";

const config = { dialect: "postgresql", version: "18" };
const kit = new DDLKit(config).use(jsonSchema).use(diff);
const source = kit.buildSchema("CREATE TABLE books(id INT PRIMARY KEY);");
const desired = kit.buildSchema(
  "CREATE TABLE books(id INT PRIMARY KEY, title TEXT);",
);

const validation = kit.validate(desired);
const rows = kit.jsonSchema(desired);
const result = kit.diff(source, desired);
console.log(
  JSON.stringify(
    {
      valid: validation.valid,
      schema: rows.schemas.books,
      result,
    },
    null,
    2,
  ),
);
