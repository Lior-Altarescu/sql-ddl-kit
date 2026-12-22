import type { Constraint, CreateIndex, Target } from "sql-ddl-kit";
import type { Change } from "./index.js";

export function keyChecks(
  change: Change,
  target: Target,
): Array<{ kind: string; sql: string }> | null {
  const key = change.after as Constraint | CreateIndex;
  const q = target.dialect === "mysql" ? "`" : '"';
  const quote = (name: string) => q + name.replaceAll(q, q + q) + q;
  const table = change.table.map(quote).join(".");
  const count = "SELECT COUNT(*) AS incompatible_rows FROM ";
  if (key.kind === "ForeignKey") {
    if (key.notValid || key.references.length !== key.columns.length)
      return null;
    const parent = key.table.map(quote).join(".");
    const child = key.columns.map((name) => "c." + quote(name));
    const present = child.map((c) => c + " IS NOT NULL").join(" AND ");
    const matches = key.references
      .map((name, i) => "p." + quote(name) + " = " + child[i])
      .join(" AND ");
    return [
      {
        kind: "foreign-key",
        sql:
          count +
          `${table} AS c WHERE ${present} AND NOT EXISTS (SELECT 1 FROM ${parent} AS p WHERE ${matches})`,
      },
    ];
  }
  let columns: string[];
  if (key.kind === "CreateIndex") {
    if (key.where || key.method || key.options || key.fulltext || key.spatial)
      return null;
    columns = [];
    for (const part of key.columns) {
      if (part.name === null || part.operatorClass || part.prefix !== undefined)
        return null;
      columns.push(quote(part.name));
    }
    if (!key.unique) return [];
  } else if (key.kind === "Unique" || key.kind === "PrimaryKey") {
    columns = key.columns.map((name, i) => {
      const part = key.parts?.[i];
      const prefix = part?.name != null && part.prefix;
      return prefix ? "LEFT(" + quote(name) + ", " + prefix + ")" : quote(name);
    });
  } else return null;

  // Count every row involved in a collision, excluding partially NULL keys.
  const populated = columns.map((c) => c + " IS NOT NULL").join(" AND ");
  const checks = [];
  if (key.kind === "PrimaryKey") {
    const missing = columns.map((c) => c + " IS NULL").join(" OR ");
    checks.push({ kind: "null-key", sql: count + table + " WHERE " + missing });
  }
  checks.push({
    kind: "duplicate-key",
    sql:
      count +
      `(SELECT COUNT(*) OVER (PARTITION BY ${columns.join(", ")}) AS occurrences FROM ${table} WHERE ${populated}) AS key_groups WHERE occurrences > 1`,
  });
  return checks;
}
