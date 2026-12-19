export type * from "./config.js";
export type * from "./ast.js";
export type * from "./schema.js";
export type { CreateTable as Table } from "./ast.js";

import type { DatabaseConfig } from "./config.js";
import type { Schema } from "./schema.js";

export interface PluginContext {
  readonly config: Readonly<DatabaseConfig>;
  /** Build SQL or check ownership of a model without reparsing it. */
  schema(input: string | Schema): Schema;
  /** Original SQL for a model prepared by the same instance. */
  source(schema: Schema): string;
}
export interface DDLKitPlugin<
  Methods extends object = Record<string, (...args: never[]) => unknown>,
> {
  readonly name: string;
  /** Return undefined to defer to the next adapter or the built-in grammar. */
  prepareSchema?(
    sql: string,
    config: Readonly<DatabaseConfig>,
  ): Schema | undefined;
  install(context: PluginContext): Methods;
}
