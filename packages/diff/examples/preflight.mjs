import { readRiskContext, runPreflight } from "sql-ddl-kit-diff";
import { review } from "./review.mjs";

// Pass a callback returning rows from a single, read-only connection.
// Only use trusted SQL and a connection with visibility into all affected rows.
export async function preflight(before, after, target, query) {
  const session = await readRiskContext(target, query);
  const { sql } = review(before, after, session.target, session.options);
  const report = await runPreflight(before, after, session.target, query);
  return {
    sql,
    rows: report.status,
    checks: report.checks,
    unsupported: report.unsupported,
  };
}
