import { buildSchema, type Schema, type Target } from "sql-ddl-kit";
import type { DiffOptions } from "./analysis.js";

// The plugin creates a fresh options object per call. Functional callers
// never keep state, even if their options are reused for another dialect.
const models = new WeakMap<DiffOptions, Map<string, Schema>>();
export function prepare(options: DiffOptions, inputs: Map<string, Schema>) {
  models.set(options, inputs);
}
export function getPrepared(sql: string, options: DiffOptions) {
  return models.get(options)?.get(sql);
}
export function registerPrepared(
  sql: string,
  schema: Schema,
  options: DiffOptions,
) {
  models.get(options)?.set(sql, schema);
}
export function inputModel(sql: string, config: Target, options: DiffOptions) {
  return getPrepared(sql, options) ?? buildSchema(sql, config);
}

// The standalone comparator groups positional edits and reports unsupported
// PostgreSQL moves. Replay uses the underlying structural comparison.
const automatic = new WeakSet<DiffOptions>();
export function automaticOptions(): DiffOptions {
  const options = {};
  automatic.add(options);
  return options;
}
export function isAutomatic(options: DiffOptions) {
  return automatic.has(options);
}
