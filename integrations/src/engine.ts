import {
  analyze,
  catalog,
  compare,
  dependencies,
  inspect,
  jsonSchema,
  parse,
  target,
  validate,
} from "./schema.js";
import { Session } from "./session.js";
import type { Version } from "mylitedb";
export type Args = Record<string, string>;
export function dispatch(session: Session, name: string, p: Args): unknown {
  const t = target(p.dialect, p.version);
  switch (name) {
    case "parse_sql":
      return { statements: parse(p.sql, t) };
    case "validate_schema":
      return validate(p.sql, t);
    case "inspect_table":
      return inspect(p.schema, t, p.table);
    case "find_dependencies":
      return dependencies(p.schema, t, p.table, p.column);
    case "compare_schemas":
      return compare(p.before, p.after, t);
    case "analyze_migration":
      return analyze(p.schema, p.sql, t);
    case "generate_migration":
      return compare(p.before, p.after, t);
    case "generate_json_schema":
      return jsonSchema(p.schema, t);
    case "create_database":
      if (t.dialect !== "mysql") throw Error("Execution supports MySQL only");
      return session.create(p.databaseId, t.version as Version, p.sql);
    case "execute_sql":
      return session.execute(p.databaseId, p.sql);
    case "fork_database":
      return session.fork(p.databaseId, p.newId);
    case "reset_database":
      return session.reset(p.databaseId);
    case "close_database":
      return session.close(p.databaseId);
    case "catalog":
      return { tables: catalog(p.schema, t) };
    default:
      throw Error("Unknown operation");
  }
}
export function respond(session: Session, name: string, args: Args) {
  try {
    const result = dispatch(session, name, args);
    const json = JSON.stringify(result);
    if (Buffer.byteLength(json) > 512000)
      throw Error(
        "Result exceeds 512 KB. Narrow the query. Earlier writes may have run.",
      );
    return { result };
  } catch (e) {
    return {
      error:
        String(e instanceof Error ? e.message : e).slice(0, 4096) ||
        "Operation failed",
    };
  }
}
