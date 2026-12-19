import { pathToFileURL } from "node:url";
import Ajv from "ajv/dist/2020.js";
import { buildSchema } from "sql-ddl-kit";
import { fromSchema } from "sql-ddl-kit-json-schema";
import { editions } from "./editions.js";

// SQL JSON alone allows arbitrary JSON. This endpoint requires a nonempty path.
export function editionApi(target) {
  const { before, plan } = editions(target);
  const db = buildSchema(before, target);
  const { schemas } = fromSchema(db, {
    ...target,
    mode: "insert",
    jsonColumns: "explicit",
    overrides: {
      "editions.metadata": {
        type: "object",
        required: ["path"],
        properties: { path: { type: "string", minLength: 1 } },
      },
    },
  });
  const validate = new Ajv({ allErrors: true, ownProperties: true }).compile(
    schemas.editions,
  );
  return { schema: schemas.editions, validate, plan };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [
    dialect = "mysql",
    version = dialect === "mysql" ? "9.7" : "18",
    payload = '{"book_id":7,"metadata":{"path":"/docs"}}',
  ] = process.argv.slice(2);
  const { validate, plan } = editionApi({ dialect, version });
  const valid = validate(JSON.parse(payload));
  console.log(
    JSON.stringify(
      {
        valid,
        errors: validate.errors,
        risk: plan.risk,
        preview: plan.sql,
      },
      null,
      2,
    ),
  );
  if (!valid) process.exitCode = 1;
}
