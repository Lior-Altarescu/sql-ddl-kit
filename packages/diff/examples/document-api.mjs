import { pathToFileURL } from "node:url";
import Ajv from "ajv/dist/2020.js";
import { buildSchema } from "sql-ddl-kit";
import { fromSchema } from "sql-ddl-kit-json-schema";
import { documents } from "./documents.js";

// SQL JSON alone allows arbitrary JSON. This endpoint requires a nonempty path.
export function documentApi(target) {
  const { before, plan } = documents(target);
  const db = buildSchema(before, target);
  const { schemas } = fromSchema(db, {
    ...target,
    jsonColumns: "explicit",
    overrides: {
      "documents.metadata": {
        type: "object",
        required: ["path"],
        properties: { path: { type: "string", minLength: 1 } },
      },
    },
  });
  // The endpoint explicitly accepts only these two fields.
  const { tenant_id, metadata } = schemas.documents.properties;
  const schema = {
    type: "object",
    properties: { tenant_id, metadata },
    required: ["tenant_id", "metadata"],
    additionalProperties: false,
  };
  const validate = new Ajv({ allErrors: true, ownProperties: true }).compile(
    schema,
  );
  return { schema, validate, plan };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [
    dialect = "mysql",
    version = dialect === "mysql" ? "9.7" : "18",
    payload = '{"tenant_id":7,"metadata":{"path":"/docs"}}',
  ] = process.argv.slice(2);
  const { validate, plan } = documentApi({ dialect, version });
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
