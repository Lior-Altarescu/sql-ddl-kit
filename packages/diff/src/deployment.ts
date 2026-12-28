import { parse, type Target } from "sql-ddl-kit";
import {
  ddl,
  planMigration,
  planWithPreview,
  previewDDL,
  type DiffOptions,
  type SchemaInput,
  type Rename,
} from "./analysis.js";

export interface DeploymentOptions extends DiffOptions {
  /** Recreate explicitly selected trailing columns after verifying every value is null. */
  reorderNullColumns?: readonly { table: string[]; columns: string[] }[];
  /** PostgreSQL source dumps only. Ignore simple literal seed INSERT statements. */
  ignoreSourceInserts?: boolean;
  /** Authorize this exact literal MySQL definer for an isolated arithmetic function addition. */
  mysqlDefiner?: { user: string; host: string };
  /** PostgreSQL only. Selected tables and their partitions must be empty. */
  rebuildEmptyTables?: readonly string[][];
  /** PostgreSQL views explicitly allowed to lose their identity and grants. */
  recreateViews?: readonly string[][];
  transaction?: boolean;
}
function inverseRenames(renames: readonly Rename[]): Rename[] {
  const moves = new Map(
    renames
      .filter((r) => r.object === "table")
      .map((r) => [JSON.stringify(r.from), r.to]),
  );
  return renames.map((r) =>
    r.object === "table"
      ? { object: "table", from: r.to, to: r.from }
      : {
          object: "column",
          table: moves.get(JSON.stringify(r.table)) ?? r.table,
          from: r.to,
          to: r.from,
        },
  );
}

/** Builds a review artifact. No connection or automatic execution. */
export function planDeployment(
  before: SchemaInput,
  after: SchemaInput,
  target: Target,
  options: DeploymentOptions = {},
  outerTransaction = false,
) {
  if (options.transaction && target.dialect !== "postgresql")
    throw new Error("Transaction wrapping requires standard PostgreSQL DDL");
  const { plan, source, sql, renames, blocked } = planWithPreview(
    before,
    after,
    target,
    options,
  );
  if (blocked)
    return {
      ...plan,
      forwardSQL: "",
      rollbackSQL: null,
      rollbackReason: blocked,
    };
  // The public result exposes risks, not the internal suggestion list.
  // Never infer a move or repeat a potentially quadratic set of candidates.
  if (plan.suggestions.length) {
    const hints = new Map<string, string>();
    for (const candidate of plan.suggestions) {
      const key =
        candidate.object === "column"
          ? [candidate.table, candidate.from]
          : [candidate.from];
      hints.set(
        JSON.stringify(key),
        candidate.ambiguous
          ? "Multiple possible rename mappings exist. Supply explicit renames to preserve the intended values."
          : "Possible rename to " +
              JSON.stringify(candidate.to) +
              ". Supply an explicit rename to preserve existing data.",
      );
    }
    for (const c of plan.changes) {
      if (c.kind !== "drop" || (c.object !== "column" && c.object !== "table"))
        continue;
      const hint = hints.get(
        JSON.stringify(
          c.object === "column" ? [c.table, c.name![0]] : [c.table],
        ),
      );
      if (hint) c.risk.reasons.push(hint);
    }
  }
  const indexes = plan.changes.every(
    (c) => c.object === "index" && c.kind === "add",
  );
  let forwardSQL = sql;
  const statements = indexes ? parse(forwardSQL, target) : [];
  // InnoDB may discard an automatically created supporting index when a
  // covering index is added. SHOW CREATE cannot prove its provenance.
  const coversForeignKey =
    target.dialect === "mysql" &&
    indexes &&
    source.relationships.some((fk) =>
      statements.some(
        (s) =>
          s.kind === "CreateIndex" &&
          JSON.stringify(s.table) === JSON.stringify(fk.from) &&
          fk.columns.every(
            (name, i) =>
              s.columns[i]?.name?.toLowerCase() === name.toLowerCase(),
          ),
      ),
    );
  const reversible =
    !coversForeignKey &&
    ((indexes &&
      statements.every((s) => s.kind === "CreateIndex" && !s.ifNotExists)) ||
      plan.changes.every((c) => c.kind === "rename"));
  // An omitted option or an anonymous key may be known only on the
  // original table. Reverse the actual edits rather than recreating a
  // partial requested definition with different defaults or index names.
  const rollbackSource =
    target.dialect === "mysql" && reversible && !plan.identical
      ? ddl(before, target, options.referenceSchema) + "\n;\n" + sql
      : after;
  let rollbackSQL = plan.identical
    ? ""
    : reversible
      ? previewDDL(rollbackSource, before, target, {
          renames: inverseRenames(renames),
          referenceSchema: options.referenceSchema,
          ignoreColumnOrder: options.ignoreColumnOrder,
        })
      : null;
  if (options.transaction && !outerTransaction && forwardSQL) {
    forwardSQL = "BEGIN;\n" + forwardSQL + "\nCOMMIT;";
    if (rollbackSQL) rollbackSQL = "BEGIN;\n" + rollbackSQL + "\nCOMMIT;";
  }
  return {
    ...plan,
    forwardSQL,
    rollbackSQL,
    rollbackReason: coversForeignKey
      ? "A new index can replace the index supporting a MySQL foreign key. Inspect live indexes before rollback."
      : reversible
        ? null
        : "Reverse DDL cannot guarantee recovery of stored values or dependencies. Prepare a reviewed recovery plan.",
  };
}

// Preserve the physical table and its dependent objects when consumers only
// require a specific result-column order.
export function columnOrderQuery(
  before: SchemaInput,
  after: SchemaInput,
  target: Target,
): string {
  const { changes } = planMigration(before, after, target);
  if (changes.length !== 1 || changes[0].object !== "columnOrder")
    throw new Error("Expected only a column order change on one table");
  const q = target.dialect === "mysql" ? "`" : '"';
  const quote = (s: string) => q + s.replaceAll(q, q + q) + q;
  const change = changes[0];
  return (
    "SELECT " +
    (change.after as string[]).map(quote).join(", ") +
    " FROM " +
    change.table.map(quote).join(".") +
    ";"
  );
}
