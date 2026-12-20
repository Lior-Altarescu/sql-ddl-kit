import type { DatabaseConfig, DDLKitPlugin, Schema } from "sql-ddl-kit-types";

export const plugin = {
  name: "example",
  install(context) {
    return { sourceOf: (schema: Schema) => context.source(schema) };
  },
} satisfies DDLKitPlugin;

export const config: DatabaseConfig = { dialect: "postgresql", version: "18" };
// @ts-expect-error PostgreSQL versions cannot be used with MySQL
export const mismatch: DatabaseConfig = { dialect: "mysql", version: "18" };

export type {
  MySQLConfig,
  PostgreSQLConfig,
  PluginContext,
  Table,
  Column,
  SchemaObject,
  Statement,
  Diagnostic,
  DependencyGraph,
  PostgresManifest,
  PostgresPlugin,
} from "sql-ddl-kit-types";

export const lts: DatabaseConfig = { dialect: "mysql", version: "8.4" };
