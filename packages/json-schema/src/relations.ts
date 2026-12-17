import type { Schema } from "sql-ddl-kit";
import { guardNames } from "./names.js";
import type { Result, Options } from "./model.js";

// Each root is independently compilable, even if foreign keys form cycles.
export function nest(result: Result, options: Options, db: Schema) {
  const { schemas, relationships, diagnostics } = result;
  const keyword = options.draft === "7" ? "definitions" : "$defs";
  const joins = new Map<string, Map<string, string>>();
  // Keep identifiers separate until lookup. The quoted table "sales.users"
  // must never satisfy a foreign key to a missing table in schema sales.
  const known = new Set(db.tables.map((t) => JSON.stringify(t.name)));
  const aliases = new Set<string>();
  const ambiguous = new Set<string>();
  const candidates = relationships.map((fk) => {
    const table = fk.from.join(".");
    const column = fk.columns[0];
    const name =
      fk.columns.length === 1 && column.endsWith("_id") && column !== "_id"
        ? column.slice(0, -3)
        : fk.table.at(-1)!;
    const alias = JSON.stringify([table, name]);
    if (aliases.has(alias)) ambiguous.add(alias);
    aliases.add(alias);
    return { fk, table, name, alias };
  });
  // Do not assign the first of several matching joins arbitrarily. Keep the
  // flat keys and original relationship metadata available to callers.
  for (const { fk, table, name, alias } of candidates) {
    const target = fk.table.join(".");
    const properties = schemas[table].properties;
    if (
      !known.has(JSON.stringify(fk.table)) ||
      Object.hasOwn(properties, name) ||
      ambiguous.has(alias)
    ) {
      diagnostics.push({
        severity: "warning",
        code: "UNRESOLVED_RELATIONSHIP",
        message: "Cannot add " + name + " referencing " + target,
        table,
      });
      continue;
    }
    const refs = joins.get(table) ?? new Map<string, string>();
    refs.set(name, target);
    joins.set(table, refs);
  }
  // Traversal is iterative, but validators may compile references recursively.
  // Bound each document independently and keep the original foreign keys.
  const targets = new Map<string, Set<string>>();
  roots: for (const [table, refs] of joins) {
    const reachable = new Set<string>();
    const pending = new Set([table]);
    for (const ref of pending) {
      for (const next of joins.get(ref)?.values() ?? []) {
        reachable.add(next);
        if (reachable.size > 128) {
          diagnostics.push({
            severity: "warning",
            code: "RELATIONSHIP_LIMIT",
            table,
            message:
              "More than 128 reachable definitions. Returning the flat schema.",
          });
          continue roots;
        }
        pending.add(next);
      }
    }
    targets.set(table, reachable);
    for (const [name, target] of refs) {
      const pointer = encodeURIComponent(
        target.replaceAll("~", "~0").replaceAll("/", "~1"),
      );
      schemas[table].properties[name] = {
        anyOf: [{ $ref: "#/" + keyword + "/" + pointer }, { type: "null" }],
      };
    }
  }
  for (const schema of Object.values(schemas)) guardNames(schema);
  const definitions = Object.fromEntries(
    Object.entries(schemas).map(([key, { $schema, ...body }]) => [key, body]),
  );
  for (const [table, reachable] of targets) {
    schemas[table][keyword] = Object.fromEntries(
      [...reachable].map((key) => [key, definitions[key]]),
    );
  }
}
