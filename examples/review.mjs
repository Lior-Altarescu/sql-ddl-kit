// Offline review of two SQL files. This program never opens a database connection.
import { readFile } from "node:fs/promises";
import { DDLKit } from "sql-ddl-kit";
import { SchemaDiff } from "sql-ddl-kit-diff";
import { JSONSchemaGenerator } from "sql-ddl-kit-json-schema";

const [dialect, version, sourceFile, desiredFile] = process.argv.slice(2);
if (
  process.argv.length !== 6 ||
  !desiredFile ||
  !["mysql", "postgresql"].includes(dialect)
)
  throw new Error(
    "Usage: node examples/review.mjs <mysql|postgresql> <version> <source.sql> <desired.sql>",
  );

const config = { dialect, version };
const source = await readFile(sourceFile, "utf8");
const desired = await readFile(desiredFile, "utf8");
const validation = new DDLKit(config).validate(desired);
if (!validation.valid) {
  console.error(JSON.stringify(validation.diagnostics, null, 2));
  process.exitCode = 1;
} else {
  const result = new SchemaDiff(config).compare(source, desired);
  const insert = new JSONSchemaGenerator(config).generate(desired, {
    mode: "insert",
  });
  console.log(
    JSON.stringify(
      {
        result,
        validation: {
          complete: validation.complete,
          diagnostics: validation.diagnostics,
        },
        insertSchemas: insert.schemas,
      },
      null,
      2,
    ),
  );
}
