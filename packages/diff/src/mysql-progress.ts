import { parse, type Target } from "sql-ddl-kit";
import { compareSchemas, previewDDL, type DiffOptions } from "./analysis.js";
import { readSnapshot, type SchemaSnapshot } from "./introspect.js";

/** Read-only comparison with the original standard MySQL deployment.
 * A catalog match proves neither statement history nor row preservation.
 * Never infer a safe retry or rollback from this report.
 */
export function inspectMysqlProgress(
  before: SchemaSnapshot,
  after: string,
  observed: SchemaSnapshot,
  target: Target,
  options: DiffOptions & { approvedSQL: string },
) {
  if (target.dialect !== "mysql")
    throw new Error("Progress inspection requires MySQL");
  const baseline = readSnapshot(before, target);
  const current = readSnapshot(observed, target);
  if (before.schema !== observed.schema)
    throw new Error("Progress inspection requires the same database");
  const sql = previewDDL(baseline, after, target, options);
  if (!sql || sql !== options.approvedSQL)
    throw new Error("Expected the exact nonempty approved deployment SQL");
  const statements = parse(sql, target);
  const totalStatements = statements.length;
  // Parse boundaries, including quoted semicolons. Compare the entire catalog
  // to every prefix, so out-of-order or ambiguous states cannot authorize a
  // skip. Never generate a resume script from an observation.
  const matches: number[] = [];
  for (let n = 0; n <= totalStatements; n++) {
    const end = n === totalStatements ? sql.length : statements[n].start.offset;
    const prefix = baseline + "\n;\n" + sql.slice(0, end);
    if (!compareSchemas(prefix, current, target).length) matches.push(n);
  }
  const matchedStatements = matches.length === 1 ? matches[0] : null;
  const status =
    matchedStatements === null
      ? ("diverged" as const)
      : matchedStatements === 0
        ? ("initial" as const)
        : matchedStatements === totalStatements
          ? ("complete" as const)
          : ("partial" as const);
  return { status, matchedStatements, totalStatements };
}
