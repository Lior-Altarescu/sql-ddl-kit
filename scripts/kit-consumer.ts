import {
  DDLKit,
  type MySQLConfig,
  type PostgreSQLConfig,
  type Schema,
  type Target,
} from "sql-ddl-kit";
import type {
  DatabaseConfig,
  DDLKitPlugin,
  Table,
  Column,
} from "sql-ddl-kit-types";
import { diff, type SchemaDiff } from "sql-ddl-kit-diff";
import { jsonSchema, type Result } from "sql-ddl-kit-json-schema";

const mysql: MySQLConfig = { dialect: "mysql", version: "8.4" };
const pg: PostgreSQLConfig = { dialect: "postgresql", version: "18" };
const stats = {
  name: "stats",
  install(context) {
    return {
      countTables(input: Schema | string) {
        return context.schema(input).tables.length;
      },
    };
  },
} satisfies DDLKitPlugin;
function run(config: DatabaseConfig) {
  const legacy: Target = config;
  const core = new DDLKit(legacy);
  const kit = core.use(diff).use(jsonSchema).use(stats);
  const sql = "CREATE TABLE docs(id INT PRIMARY KEY);";
  const prepared: Schema = kit.buildSchema(sql);
  const table: Table = prepared.tables[0]!;
  const column: Column = table.columns[0]!;
  const output: Result = kit.jsonSchema(prepared, { mode: "insert" });
  const result: SchemaDiff = kit.diff(prepared, sql);
  if (
    !kit.validate(prepared).valid ||
    !output.schemas.docs ||
    !result.identical ||
    column.name !== "id" ||
    kit.countTables(prepared) !== 1
  )
    throw Error("Kit consumer failed");
}
run(mysql);
run(pg);
function typeChecks() {
  const bare = new DDLKit(pg);
  // @ts-expect-error register the plugin first
  bare.diff("", "");
  // @ts-expect-error mismatched version
  new DDLKit({ dialect: "mysql", version: "18" });
  // @ts-expect-error only operation options belong here
  bare.use(jsonSchema).jsonSchema("", { dialect: "mysql" });
  // @ts-expect-error cross-dialect settings
  new DDLKit({ dialect: "postgresql", sqlMode: [] });
}
