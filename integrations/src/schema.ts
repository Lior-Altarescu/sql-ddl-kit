import {
  buildSchema,
  parse,
  validateSchema,
  type DatabaseConfig,
} from "sql-ddl-kit";
import { diffSchemas } from "sql-ddl-kit-diff";
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

export const targets = {
  mysql: ["8.4", "9.7", "26.7", "26.10"],
  postgresql: ["18", "19"],
} as const;
export function target(dialect = "mysql", version?: string): DatabaseConfig {
  if (dialect !== "mysql" && dialect !== "postgresql")
    throw Error("Choose mysql or postgresql");
  const versions: readonly string[] = targets[dialect];
  version ??= versions[0];
  if (!versions.includes(version))
    throw Error(
      "Unsupported " + dialect + " version. Expected " + versions.join(", "),
    );
  return {
    dialect,
    version,
    maxInputLength: 512000,
    maxTokens: 100000,
  } as DatabaseConfig;
}
export type Issue = {
  message: string;
  code: string;
  line: number;
  column: number;
  severity: string;
};
export function validate(sql: string, t: DatabaseConfig) {
  try {
    const { valid, complete, diagnostics } = validateSchema(sql, t);
    const issues: Issue[] = diagnostics.map((d) => ({
      code: d.code,
      message: d.message,
      line: d.start?.line ?? 1,
      column: d.start?.column ?? 1,
      severity: d.severity,
    }));
    return { valid, complete, issues };
  } catch (err) {
    const e = err as Error & { position?: { line: number; column: number } };
    let pos = e.position;
    // Some replay failures have no source span. Attribute those to the failing statement.
    if (!pos)
      try {
        const statements = parse(sql, t);
        if (statements.length <= 80)
          for (const s of statements) {
            try {
              buildSchema(sql.slice(0, s.end.offset), t);
            } catch {
              pos = s.start;
              break;
            }
          }
      } catch {}
    return {
      valid: false,
      complete: false,
      issues: [
        {
          code: "DDL",
          message: e.message,
          line: pos?.line ?? 1,
          column: pos?.column ?? 1,
          severity: "error",
        },
      ],
    };
  }
}
export function requireValid(sql: string, t: DatabaseConfig) {
  const result = validate(sql, t);
  if (result.valid !== true || !result.complete)
    throw Error(
      result.issues
        .map((d) => d.line + ":" + d.column + " " + d.message)
        .join("\n") || "Schema validation is incomplete",
    );
}
export function catalog(sql: string, t: DatabaseConfig) {
  const db = buildSchema(sql, t);
  return db.tables.map((table) => ({
    name: table.name.join("."),
    line: table.start.line,
    columns: table.columns.map((c) => ({
      name: c.name,
      type: sql.slice(c.dataType.start.offset, c.dataType.end.offset),
      line: c.start.line,
    })),
    constraints: table.constraints.map((c) =>
      sql.slice(c.start.offset, c.end.offset),
    ),
  }));
}
export function inspect(sql: string, t: DatabaseConfig, name: string) {
  const table = catalog(sql, t).find((x) => x.name === name);
  if (!table) throw Error("Unknown table " + name);
  return table;
}
export function dependencies(
  sql: string,
  t: DatabaseConfig,
  table: string,
  column: string,
) {
  const graph = buildSchema(sql, t).dependencyGraph;
  const source = graph.column(table.split("."), column);
  if (!source) throw Error("Unknown column " + table + "." + column);
  const downstream = graph.dependentsOf(source.id);
  const upstream = graph.dependenciesOf(source.id);
  const nodes = [source, ...downstream, ...upstream];
  const ids = new Set(nodes.map((n) => n.id));
  return {
    source,
    upstream,
    downstream,
    edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
  };
}
export function compare(before: string, after: string, t: DatabaseConfig) {
  requireValid(before, t);
  requireValid(after, t);
  const plan = diffSchemas(before, after, t);
  return {
    identical: plan.identical,
    sql: plan.sql,
    risk: plan.risk,
    reviewRequired: !plan.identical && !plan.sql,
  };
}
export function appendDDL(schema: string, sql: string) {
  return schema.trim() ? schema.trimEnd() + "\n;\n" + sql : sql;
}
export function analyze(schema: string, sql: string, t: DatabaseConfig) {
  const statements = parse(sql, t);
  if (!statements.length) throw Error("Expected migration DDL");
  if (statements.length > 100)
    throw Error("Review up to 100 migration statements at a time");
  const rank = ["none", "low", "medium", "high", "critical"];
  let previous = schema;
  const steps = statements.map((s) => {
    const next = appendDDL(schema, sql.slice(0, s.end.offset));
    const step = compare(previous, next, t);
    previous = next;
    const destructive =
      s.kind === "Truncate" ||
      (s.kind === "AlterTable" &&
        s.actions.some((a) => a.kind === "DropColumn"));
    const level = destructive
      ? "critical"
      : step.reviewRequired
        ? "critical"
        : (step.risk.level ?? "none");
    return {
      kind: s.kind,
      line: s.start.line,
      level,
      changes: step.risk.changes,
      reviewRequired: step.reviewRequired,
      destructive,
    };
  });
  const plan = compare(schema, previous, t);
  const level = steps.reduce<string>(
    (worst, s) =>
      rank.indexOf(s.level) > rank.indexOf(worst) ? s.level : worst,
    plan.risk.level ?? "none",
  );
  return {
    ...plan,
    risk: { ...plan.risk, level },
    steps,
    reviewRequired: plan.reviewRequired || steps.some((s) => s.reviewRequired),
  };
}
export function jsonSchema(sql: string, t: DatabaseConfig) {
  requireValid(sql, t);
  return generateJsonSchema(sql, t);
}
export { parse };
