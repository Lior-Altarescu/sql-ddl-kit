import { DDLKit, buildSchema, type Target } from "sql-ddl-kit";
import type { Schema } from "sql-ddl-kit-types";

const config: Target = { dialect: "mysql", version: "9.7" };
const kit = new DDLKit(config);
const sql = "CREATE TABLE docs(id INT PRIMARY KEY)";
const standalone: Schema = buildSchema(sql, config);
const model: Schema = kit.buildSchema(kit.generate(kit.parse(sql)));
if (
  !kit.validate(model).valid ||
  standalone.tables[0]?.name[0] !== "docs" ||
  model.tables[0]?.name[0] !== "docs"
)
  throw Error("Core round trip failed");
if ("diff" in kit || "jsonSchema" in kit) throw Error("Unexpected plugin");

function invalidCalls() {
  // @ts-expect-error configuration is immutable
  kit.config.version = "18";
  // @ts-expect-error no implicit registration
  kit.jsonSchema(sql);
  // @ts-expect-error no implicit registration
  kit.diff(sql, sql);
}
