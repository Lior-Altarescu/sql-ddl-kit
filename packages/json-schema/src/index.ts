import {
  DDLKit,
  buildSchema,
  type DatabaseConfig,
  type Schema,
  type Constraint,
} from "sql-ddl-kit";
import type { Options, JsonSchema, Result, Warn, Document } from "./model.js";
import { mapType, domainConstraints, nullable } from "./types.js";
import { applyCheck } from "./checks.js";
import { inferPaths } from "./hints.js";
import { guardNames } from "./names.js";
import { nest } from "./relations.js";
export type {
  Options,
  JsonSchema,
  Result,
  Diagnostic,
  Document,
} from "./model.js";

export function generateJsonSchema(sql: string, options: Options): Result {
  return fromSchema(buildSchema(sql, options), options);
}

// Only include direct references in this expression. The dependency graph's
// transitive closure would include inputs of other generated columns too.
function inputs(
  tree: Extract<Constraint, { kind: "Generated" }>["tree"],
  names: Map<string, string>,
  mysql: boolean,
) {
  const result = new Set<string>();
  function visit(node: unknown): void {
    if (!node || typeof node !== "object") return;
    if ("kind" in node && node.kind === "Reference") {
      const ref = (node as { name: string[]; kind: "Reference" }).name.at(-1)!;
      const name = names.get(mysql ? ref.toLowerCase() : ref);
      if (name !== undefined) result.add(name);
      return;
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(tree);
  return [...result];
}

function literal(text: string, schema: JsonSchema) {
  if (/^null$/i.test(text)) return null;
  if (typeof schema === "boolean") return;
  if (/^'(?:[^'\\]|'')*'$/s.test(text)) {
    const unquoted = text.slice(1, -1).replaceAll("''", "'");
    if (schema.type === "string" || schema.enum) return unquoted;
    text = unquoted;
  }
  if (/^(true|false)$/i.test(text)) {
    const value = text.toLowerCase() === "true";
    if (schema.type === "boolean") return value;
    if (schema.type === "integer") return Number(value);
    return;
  }
  if (/^[+-]?\d+(\.\d+)?$/.test(text)) {
    if (schema.type === "string") return text;
    if (schema.type === "boolean" && /^[01]$/.test(text)) return text === "1";
    if (
      (schema.type === "integer" && Number.isSafeInteger(Number(text))) ||
      (schema.type === "number" && Number.isFinite(Number(text)))
    )
      return Number(text);
  }
}

export function fromSchema(db: Schema, options: Options): Result {
  const {
    mode = "select",
    draft = "2020-12",
    jsonColumns = "permissive",
    overrides = {},
  } = options;
  if (
    !["select", "insert", "update"].includes(mode) ||
    !["nested", "flat"].includes(options.relationships ?? "flat") ||
    !["2020-12", "7"].includes(draft) ||
    !["permissive", "inferred", "explicit"].includes(jsonColumns)
  )
    throw new TypeError(
      "Unsupported mode, draft, relationship or JSON column policy",
    );
  if (options.relationships === "nested" && mode !== "select")
    throw new TypeError("Nested relationships require select mode");
  const result: Result = {
    schemas: Object.create(null),
    diagnostics: [],
    relationships: db.relationships,
    indexes: db.indexes,
    implicitIndexes: db.implicitIndexes,
    keys: Object.create(null),
  };
  const appliedOverrides = new Set<string>();
  const hints = jsonColumns === "inferred" ? inferPaths(db) : undefined;
  for (const table of db.tables) {
    const key = table.name.join(".");
    if (Object.hasOwn(result.schemas, key))
      throw new Error("Ambiguous qualified table name: " + key);
    const warn =
      (column?: string): Warn =>
      (code, message) =>
        result.diagnostics.push({
          code,
          message,
          severity: "warning",
          table: key,
          ...(column ? { column } : {}),
        });
    const properties: Record<string, JsonSchema> = Object.create(null);
    const required: string[] = [];
    const document: Document = {
      $schema:
        draft === "7"
          ? "http://json-schema.org/draft-07/schema#"
          : "https://json-schema.org/draft/2020-12/schema",
      title:
        key +
        (mode === "select" ? "" : mode === "insert" ? "Insert" : "Update"),
      type: "object",
      properties,
      additionalProperties: false,
    };
    result.schemas[key] = document;
    result.keys[key] = [
      ...table.constraints,
      ...table.columns.flatMap((c) => c.constraints),
    ].filter((c) => ["PrimaryKey", "Unique", "Index"].includes(c.kind));
    const primary = new Set(
      table.constraints.flatMap((c) =>
        c.kind === "PrimaryKey" ? c.columns : [],
      ),
    );
    const mysql = options.dialect === "mysql";
    const names =
      mode === "select" && options.includeGeneratedExpressions === true
        ? new Map(
            table.columns.map(({ name }) => [
              mysql ? name.toLowerCase() : name,
              name,
            ]),
          )
        : undefined;
    const finish: Array<() => void> = [];
    const checks: Constraint[] = [...table.constraints];
    for (const col of table.columns) {
      const { name, dataType } = col;
      const report = warn(name);
      const constraints = [
        ...col.constraints,
        ...domainConstraints(dataType, db, options, table.name),
      ];
      const has = (kind: Constraint["kind"]) =>
        constraints.some((c) => c.kind === kind);
      const pk = primary.has(name) || has("PrimaryKey");
      const identity =
        has("Identity") ||
        has("AutoIncrement") ||
        /^serial$/i.test(dataType.name) ||
        (options.dialect === "postgresql" &&
          /^(smallserial|bigserial|serial[248]?)$/i.test(dataType.name));
      const generated = constraints.find((c) => c.kind === "Generated");
      if (
        mode !== "select" &&
        (generated ||
          (identity && !options.includeIdentity) ||
          (pk && mode === "update"))
      )
        continue;
      const notNull = pk || identity || has("NotNull");
      const def = constraints.find((c) => c.kind === "Default");
      if (
        mode === "select" ||
        (mode === "insert" && notNull && !def && !identity)
      )
        required.push(name);
      const path = key + "." + name;
      let schema: JsonSchema;
      if (Object.hasOwn(overrides, path)) {
        // Both "a.b".c and a."b.c" serialize to the same flat option key.
        if (appliedOverrides.has(path))
          throw new Error("Ambiguous column override: " + path);
        appliedOverrides.add(path);
        schema = structuredClone(overrides[path]);
      } else {
        schema = mapType(dataType, db, options, report, table.name);
        if (
          /^(json|jsonb)$/i.test(dataType.name) &&
          !dataType.dimensions.length
        ) {
          if (jsonColumns === "explicit")
            throw new Error("Missing JSON override for " + path);
          if (hints && schema === true) {
            const source = db.dependencyGraph.column(table.name, name)!;
            schema = hints.shapes.get(source.id) ?? schema;
            if (hints.truncated.has(source.id))
              report(
                "JSON_HINT_LIMIT",
                "Only the first 32 levels and 256 distinct properties per JSON column are inferred",
              );
          }
        }
      }
      properties[name] = schema;
      checks.push(...col.constraints);
      finish.push(() => {
        let value = properties[name];
        const annotations: Record<string, unknown> = {};
        if (generated) {
          annotations.readOnly = true;
          if (names)
            annotations["x-sql-generated"] = {
              sourceSql: generated.expression,
              storage: generated.storage,
              dependencies: inputs(generated.tree, names, mysql),
            };
        }
        if (def) {
          const v = literal(def.expression, value);
          if (v !== undefined) annotations.default = v;
          else
            report(
              "DYNAMIC_DEFAULT",
              "Database evaluates the default expression",
            );
        }
        if (!notNull) value = nullable(value);
        properties[name] = Object.keys(annotations).length
          ? {
              ...(typeof value === "boolean" ? { allOf: [value] } : value),
              ...annotations,
            }
          : value;
      });
    }
    for (const c of checks)
      if (c.kind === "Check" && c.enforced !== false) {
        if (c.notValid && mode === "select")
          warn()("NOT_VALID_CHECK", "Existing rows may not satisfy this CHECK");
        else applyCheck(c.tree, properties, options, warn());
      }
    for (const wrap of finish) wrap();
    if (required.length) document.required = required;
    if (mode === "update") document.minProperties = 1;
  }
  if (options.relationships === "nested") nest(result, options, db);
  else for (const doc of Object.values(result.schemas)) guardNames(doc);
  return result;
}

import type { DDLKitPlugin } from "sql-ddl-kit";
import type { JsonSchemaOptions } from "./model.js";
export type { JsonSchemaOptions } from "./model.js";
export const jsonSchema: DDLKitPlugin<{
  jsonSchema(input: string | Schema, options?: JsonSchemaOptions): Result;
}> = {
  name: "jsonSchema",
  install(context) {
    return {
      jsonSchema(input, options = {}) {
        return fromSchema(context.schema(input), {
          ...options,
          ...context.config,
        });
      },
    };
  },
};

/** Generate JSON Schema directly from SQL using the shared parser. */
export class JSONSchemaGenerator {
  readonly #kit;
  constructor(config: DatabaseConfig) {
    this.#kit = new DDLKit(config).use(jsonSchema);
  }
  generate(sql: string, options?: JsonSchemaOptions): Result {
    return this.#kit.jsonSchema(sql, options);
  }
}
