import type { Column, Constraint, Expression, Target } from "sql-ddl-kit";
import {
  planMigration,
  type CatalogQuery,
  type Change,
  type SchemaInput,
} from "./index.js";
import { keyChecks } from "./preflight-keys.js";
import { typeChecks } from "./preflight-types.js";

export interface PreflightCheck {
  table: string[];
  name?: string[];
  kind: string;
  sql: string;
}

// Never splice user-supplied SQL expressions into a query. Render only a
// small expression grammar without functions, casts, subqueries or strings.
function condition(
  expr: Expression,
  quote: (name: string) => string,
): string | null {
  if (expr.kind === "Reference" && expr.name.length === 1)
    return quote(expr.name[0]);
  if (
    expr.kind === "Literal" &&
    /^(?:NULL|[0-9]+(?:\.[0-9]+)?)$/i.test(expr.text)
  )
    return expr.text;
  if (
    expr.kind === "Binary" &&
    [
      "AND",
      "OR",
      "=",
      "<>",
      "!=",
      ">",
      "<",
      ">=",
      "<=",
      "IS",
      "IS NOT",
    ].includes(expr.operator)
  ) {
    const l = condition(expr.left, quote),
      r = condition(expr.right, quote);
    if (l && r) return "(" + l + " " + expr.operator + " " + r + ")";
  }
  return null;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const required = (col: Column) =>
  col.constraints.some((c) => c.kind === "NotNull");
const extra = (col: Column) =>
  col.constraints.filter((c) => !["Null", "NotNull"].includes(c.kind));

/** Generate count queries against the source schema. Never executes DDL. */
export function planPreflight(
  before: SchemaInput,
  after: SchemaInput,
  target: Target,
) {
  const { changes } = planMigration(before, after, target);
  const checks: PreflightCheck[] = [];
  const unsupported: Change[] = [];
  const q = target.dialect === "mysql" ? "`" : '"';
  const quote = (s: string) => q + s.replaceAll(q, q + q) + q;
  // Key equality and CHECK results on the old rows may differ after a
  // conversion. Avoid querying columns or parents that do not yet exist.
  const changedTables = changes.filter(
    (c) =>
      c.object === "table" ||
      c.object === "option" ||
      (c.object === "column" &&
        (c.kind !== "alter" ||
          !same((c.before as Column).dataType, (c.after as Column).dataType) ||
          !same(extra(c.before as Column), extra(c.after as Column)))),
  );
  const changed = (table: string[]) =>
    changedTables.some((c) => same(c.table, table));
  for (const change of changes) {
    const { object, table, kind, name } = change;
    const add = (kind: string, predicate?: string) =>
      checks.push({
        table,
        name,
        kind,
        sql:
          "SELECT COUNT(*) AS incompatible_rows FROM " +
          table.map(quote).join(".") +
          (predicate ? " WHERE " + predicate : ""),
      });
    if (object === "column") {
      const prev = change.before as Column,
        next = change.after as Column;
      if (kind === "alter") {
        if (required(next) && !required(prev))
          add("not-null", quote(prev.name) + " IS NULL");
        const tests = same(prev.dataType, next.dataType)
          ? []
          : typeChecks(prev, next, target);
        if (!tests || !same(extra(prev), extra(next))) unsupported.push(change);
        for (const t of tests ?? []) add(t.kind, t.predicate);
        continue;
      }
      if (kind === "add" && !extra(next).length) {
        if (required(next)) add("missing-backfill");
        continue;
      }
      if (kind === "drop") {
        add("discarded-values", quote(prev.name) + " IS NOT NULL");
      }
    }
    if (object === "table" && kind === "drop") add("discarded-rows");
    if (
      (object === "constraint" || object === "index") &&
      (kind === "add" ||
        (kind === "alter" && (change.before as Constraint).notValid)) &&
      !changed(table)
    ) {
      const key = change.after as Constraint;
      if (key.kind === "Check") {
        const expr = condition(key.tree, quote);
        if (expr && key.enforced !== false && !key.notValid) {
          add("check", "NOT " + expr);
          continue;
        }
      } else if (key.kind !== "ForeignKey" || !changed(key.table)) {
        const tests = keyChecks(change, target);
        if (tests) {
          for (const t of tests) checks.push({ table, name, ...t });
          continue;
        }
      }
    }
    unsupported.push(change);
  }
  return { checks, unsupported };
}

function count(rows: readonly Record<string, unknown>[]): string {
  const n = rows[0]?.incompatible_rows;
  if (
    rows.length === 1 &&
    (typeof n === "bigint" ||
      typeof n === "string" ||
      (typeof n === "number" && Number.isSafeInteger(n))) &&
    /^(0|[1-9]\d*)$/.test(String(n))
  )
    return String(n);
  throw new Error("Expected one exact nonnegative incompatible_rows count");
}

/** Use a dedicated read-only connection with visibility into all source rows. */
export async function runPreflight(
  before: SchemaInput,
  after: SchemaInput,
  target: Target,
  query: CatalogQuery,
) {
  const plan = planPreflight(before, after, target);
  const checks = [];
  for (const check of plan.checks)
    checks.push({ ...check, count: count(await query(check.sql)) });
  const status = checks.some((c) => c.count !== "0")
    ? ("blocked" as const)
    : plan.unsupported.length
      ? ("unknown" as const)
      : ("pass" as const);
  return { status, checks, unsupported: plan.unsupported };
}
