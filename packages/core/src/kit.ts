import { expandInheritance } from "./inherited.js";
import type {
  DatabaseConfig,
  DDLKitPlugin,
  PluginContext,
  Schema,
  Statement,
} from "sql-ddl-kit-types";
import { resolveDialect } from "./dialects/index.js";
import { parse } from "./parser/statements.js";
import { generate } from "./generate.js";
import { buildSchema } from "./schema.js";
import { validateModel, type ValidationResult } from "./semantic/validate.js";

function freeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child, seen);
  }
  return value;
}

// An adapter with a shared cache cannot claim another kit's model, even if
// the SQL matches. The original dialect or session settings may differ.
const ownedModels = new WeakSet<Schema>();

/** A configured parser with optional, instance-local methods. */
export class DDLKit {
  readonly config!: Readonly<DatabaseConfig>;
  readonly #context: PluginContext;
  readonly #adapters: NonNullable<DDLKitPlugin["prepareSchema"]>[] = [];
  readonly #installed = new Set<string>();
  #installing = false;
  constructor(config: DatabaseConfig) {
    resolveDialect(config);
    const copy = freeze(structuredClone(config));
    Object.defineProperty(this, "config", {
      value: copy,
      writable: false,
      configurable: false,
    });
    const sources = new WeakMap<Schema, string>();
    function source(schema: Schema) {
      const sql = sources.get(schema);
      if (sql === undefined)
        throw new TypeError(
          "Use SQL or a schema built by this DDLKit instance",
        );
      return sql;
    }
    const adapters = this.#adapters;
    this.#context = Object.freeze({
      config: copy,
      source,
      schema(input: string | Schema) {
        if (typeof input !== "string") {
          source(input);
          return input;
        }
        let prepared: Schema | undefined;
        for (const adapter of adapters) {
          prepared = adapter(input, copy);
          if (prepared === undefined) continue;
          if (
            !prepared ||
            typeof prepared.getTable !== "function" ||
            typeof prepared.dependencyGraph?.column !== "function" ||
            typeof prepared.dependencyGraph.dependentsOf !== "function" ||
            typeof prepared.dependencyGraph.dependenciesOf !== "function" ||
            ![
              prepared.dependencyGraph.nodes,
              prepared.dependencyGraph.edges,
              prepared.namespaces,
              prepared.sessionChanges,
              prepared.extensions,
              prepared.domains,
              prepared.views,
              prepared.sequences,
              prepared.tables,
              prepared.indexes,
              prepared.implicitIndexes,
              prepared.relationships,
              prepared.types,
              prepared.objects ?? [],
            ].every(Array.isArray)
          )
            throw new TypeError(
              "Expected a schema or undefined from prepareSchema",
            );
          // Returning the same object for another input would corrupt its SQL
          // provenance. A cache hit for identical SQL is already expanded.
          if (ownedModels.has(prepared)) {
            if (source(prepared) !== input)
              throw new TypeError(
                "Schema already associated with different SQL",
              );
            return prepared;
          }
          break;
        }
        if (prepared) expandInheritance(prepared);
        const model = freeze(prepared ?? buildSchema(input, copy));
        ownedModels.add(model);
        sources.set(model, input);
        return model;
      },
    });
  }
  parse(sql: string) {
    return parse(sql, this.config);
  }
  generate(statements: readonly Statement[]) {
    return generate(statements, this.config);
  }
  buildSchema(sql: string) {
    if (typeof sql !== "string") throw new TypeError("Expected SQL text");
    return this.#context.schema(sql);
  }
  validate(input: string | Schema): ValidationResult {
    return validateModel(this.#context.schema(input), this.config);
  }
  use<M extends object>(plugin: DDLKitPlugin<M>): this & M {
    if (this.#installing) throw new TypeError("Nested plugin registration");
    this.#installing = true;
    try {
      const name = plugin?.name;
      if (typeof name !== "string" || !name.trim() || this.#installed.has(name))
        throw new TypeError("Missing or duplicate plugin name");
      // Read every hook before adding any non-configurable properties.
      const { install, prepareSchema } = plugin;
      if (
        typeof install !== "function" ||
        (prepareSchema !== undefined && typeof prepareSchema !== "function")
      )
        throw new TypeError("Plugin hooks must be functions");
      const methods = install.call(plugin, this.#context);
      const entries =
        methods && typeof methods === "object" && !Array.isArray(methods)
          ? Object.entries(methods)
          : [];
      if (
        !entries.length ||
        entries.some(
          ([key, method]) =>
            !key.trim() ||
            key in this ||
            key === "then" ||
            typeof method !== "function",
        )
      )
        throw new TypeError("Plugin methods must be new functions");
      for (const [key, value] of entries)
        Object.defineProperty(this, key, { value });
      if (prepareSchema) this.#adapters.push(prepareSchema);
      this.#installed.add(name);
      return this as this & M;
    } finally {
      this.#installing = false;
    }
  }
}
