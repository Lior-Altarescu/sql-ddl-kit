import { needsTextCast } from "../casts.js";
import {
  getFunctions,
  type Column,
  type Constraint,
  type Expression,
  type Target,
} from "sql-ddl-kit";
import type { Change } from "../index.js";
import type { Conditional, Profile, RiskContext, RiskLevel } from "./types.js";
type Postgres = Extract<Target, { dialect: "postgresql" }>;

function result(
  level: RiskLevel,
  reason: string,
  tableRebuild: Conditional,
  tableScan: Conditional,
  lock:
    | "ACCESS EXCLUSIVE"
    | "SHARE"
    | "SHARE ROW EXCLUSIVE"
    | "SHARE UPDATE EXCLUSIVE" = "ACCESS EXCLUSIVE",
): Profile {
  return {
    level,
    reasons: [reason],
    algorithm: null,
    lock,
    tableRebuild,
    tableScan,
    concurrentReads: lock !== "ACCESS EXCLUSIVE",
    concurrentWrites: lock === "SHARE UPDATE EXCLUSIVE",
  };
}

// Treat unresolved functions and operators as conditional. A stable outer
// function cannot make its volatile arguments stable.
function rewriteDefault(expr: Expression, target: Postgres): Conditional {
  if (expr.kind === "Literal") return false;
  if (
    expr.kind === "Reference" &&
    /^(current_timestamp|current_date|current_time|localtimestamp|localtime)$/i.test(
      expr.name[0],
    )
  )
    return false;
  if (expr.kind !== "Call") return "conditional";
  const nested = expr.args.map((e) => rewriteDefault(e, target));
  if (nested.includes(true)) return true;
  const signatures = getFunctions(target, expr.name.at(-1)!).filter(
    (fn) =>
      expr.args.length >= fn.minArgs &&
      (fn.maxArgs === null || expr.args.length <= fn.maxArgs),
  );
  if (!signatures.length || expr.name.length > 1) return "conditional";
  if (signatures.every((fn) => fn.volatility === "volatile")) return true;
  if (
    nested.includes("conditional") ||
    !signatures.every(
      (fn) => fn.volatility === "immutable" || fn.volatility === "stable",
    )
  )
    return "conditional";
  return false;
}

function addColumn(col: Column, target: Postgres): Profile {
  const attrs = col.constraints;
  const def = attrs.find((c) => c.kind === "Default");
  if (!col.dataType.builtIn)
    return result(
      "high",
      "Domain defaults and constraints may require a scan or rewrite.",
      "conditional",
      "conditional",
    );
  if (
    /^(smallserial|serial|bigserial)$/i.test(col.dataType.name) ||
    attrs.some(
      (c) =>
        c.kind === "Identity" ||
        (c.kind === "Generated" && c.storage === "stored"),
    )
  )
    return result(
      "high",
      "Materializing a sequence or stored expression rewrites existing rows.",
      true,
      true,
    );
  const rewrite = def ? rewriteDefault(def.tree, target) : false;
  if (rewrite === true)
    return result(
      "high",
      "A volatile default must be evaluated for each existing row.",
      true,
      true,
    );
  if (rewrite === "conditional")
    return result(
      "high",
      "Default function volatility or casts can force a table rewrite.",
      "conditional",
      "conditional",
    );
  if (
    attrs.some((c) =>
      ["Check", "PrimaryKey", "Unique", "ForeignKey"].includes(c.kind),
    )
  )
    return result(
      "high",
      "An inline key or check can require validating existing rows.",
      false,
      "conditional",
    );
  if (
    attrs.some((c) => c.kind === "NotNull") &&
    (!def || (def.tree.kind === "Literal" && def.tree.text === "NULL"))
  )
    return result(
      "high",
      "Existing rows may violate the new NOT NULL requirement.",
      false,
      true,
    );
  return result(
    "low",
    "A nullable column or nonvolatile default needs only a metadata change under an exclusive lock.",
    false,
    false,
  );
}
function alterColumn(before: Column, after: Column, ctx: RiskContext): Profile {
  const a = before.dataType,
    b = after.dataType;
  if (
    a.name !== b.name &&
    [a, b].some(
      (t) => t.builtIn && /^(smallserial|serial|bigserial)$/i.test(t.name),
    )
  )
    return result(
      "high",
      "Changing SERIAL requires an exclusive lock. Adding a sequence reads existing values. Removing one discards its counter.",
      b.name === "text" ||
        (["smallint", "int", "bigint"].includes(a.name) &&
          (
            {
              smallserial: "smallint",
              serial: "int",
              bigserial: "bigint",
            } as Record<string, string>
          )[b.name] !== a.name),
      true,
    );
  const required = (col: Column) =>
    col.constraints.some((c) => c.kind === "NotNull");
  const validate = !required(before) && required(after);
  const validation = () =>
    result(
      "high",
      "SET NOT NULL checks rows unless an existing constraint proves the condition.",
      false,
      "conditional",
    );
  if (JSON.stringify(a) === JSON.stringify(b)) {
    const oldGeneration = before.constraints.find(
      (c) => c.kind === "Generated",
    );
    const generation = after.constraints.find((c) => c.kind === "Generated");
    if (
      oldGeneration &&
      generation &&
      JSON.stringify(oldGeneration.tree) !== JSON.stringify(generation.tree)
    ) {
      const stored = generation.storage === "stored";
      return result(
        "high",
        stored
          ? "Recomputing stored generated values rewrites existing rows."
          : "Changing a virtual expression changes computed values under an exclusive lock.",
        stored,
        stored ? true : "conditional",
      );
    }
    if (validate) return validation();
    if (
      after.constraints.some(
        (c) => c.kind === "Generated" || c.kind === "Identity",
      )
    )
      return result(
        "high",
        "Review generation changes for a possible rewrite.",
        "conditional",
        "conditional",
      );
    return result(
      "low",
      "Changing defaults or removing requirements affects metadata under an exclusive lock.",
      false,
      false,
    );
  }
  if (a.builtIn && b.builtIn && !a.dimensions.length && !b.dimensions.length) {
    if (a.name === "varchar" && b.name === "varchar") {
      if (
        Number(b.arguments[0] ?? Infinity) > Number(a.arguments[0] ?? Infinity)
      )
        return validate
          ? validation()
          : result(
              "low",
              "Widening VARCHAR retains existing storage under an exclusive lock.",
              false,
              false,
            );
      return result(
        "high",
        "Shortening VARCHAR rewrites the table and can reject oversized values.",
        true,
        true,
      );
    }
    // PostgreSQL can silently round existing values even when the ALTER succeeds.
    if (a.name === b.name && b.arguments.length) {
      const numeric =
        a.name === "numeric" &&
        (!a.arguments.length ||
          Number(b.arguments[1]) < Number(a.arguments[1]));
      const temporal =
        ["time", "timetz", "timestamp", "timestamptz"].includes(a.name) &&
        Number(b.arguments[0]) < Number(a.arguments[0] ?? 6);
      if (numeric || temporal)
        return result(
          "critical",
          "Reducing precision can silently round existing values during the rewrite.",
          true,
          true,
        );
    }
    // A wider numeric precision keeps the existing representation only
    // when the scale stays fixed. A higher scale still needs a rewrite.
    if (
      a.name === b.name &&
      ["numeric", "time", "timetz", "timestamp", "timestamptz"].includes(a.name)
    ) {
      if (
        a.name === "numeric" &&
        b.arguments.length &&
        (Number(b.arguments[0]) < Number(a.arguments[0]) ||
          a.arguments[1] !== b.arguments[1])
      )
        return result(
          "high",
          "Changing numeric scale or reducing precision rewrites the table and may reject values outside the new range.",
          true,
          true,
        );
      return validate
        ? validation()
        : result(
            "low",
            "Relaxing precision retains existing storage under an exclusive lock.",
            false,
            false,
          );
    }
    if (a.name === "bigint" && b.name === "timestamp")
      return result(
        "high",
        "Converting epoch values to UTC timestamps rewrites the table. Verify the time unit and the destination range.",
        true,
        true,
      );
    if (needsTextCast(before, after)) {
      if (
        /^(numeric|real|double precision|float|date|time|timetz|timestamp|timestamptz|interval|jsonb)$/.test(
          b.name,
        )
      )
        return result(
          "critical",
          "Converting text rewrites the table and may silently round, normalize or discard parts of the original value. Check precision, date settings and JSON keys.",
          true,
          true,
        );
      return result(
        "high",
        "Casting text rewrites the table and rejects invalid or out-of-range values.",
        true,
        true,
      );
    }
    const widths = ["smallint", "int", "bigint"];
    if (widths.includes(a.name) && widths.includes(b.name))
      return result(
        "high",
        "Changing integer storage width rewrites the table. Check the destination range when narrowing.",
        true,
        true,
      );
    if (
      ((a.name === "timestamp" && b.name === "timestamptz") ||
        (a.name === "timestamptz" && b.name === "timestamp")) &&
      JSON.stringify(a.arguments) === JSON.stringify(b.arguments)
    ) {
      if (!ctx.timeZone)
        return result(
          "high",
          "Timestamp conversion depends on the session time zone.",
          "conditional",
          "conditional",
        );
      if (/^(utc|gmt|etc\/utc)$/i.test(ctx.timeZone))
        return validate
          ? validation()
          : result(
              "low",
              "UTC preserves timestamp storage. Review the changed interpretation and dependent indexes.",
              false,
              false,
            );
      return result(
        "high",
        "The session time zone can shift timestamps and require a rewrite.",
        "conditional",
        "conditional",
      );
    }
  }
  return result(
    "high",
    "Type conversion may change existing values, rewrite storage or rebuild indexes.",
    "conditional",
    "conditional",
  );
}

export function postgresRisk(
  change: Change,
  target: Postgres,
  context: RiskContext,
): Profile {
  const { object, kind } = change;
  if (object === "column") {
    if (kind === "drop")
      return result(
        "critical",
        "Dropping the column removes access to its values without reclaiming row storage. Dropped columns still count toward the 1,600-column limit.",
        false,
        false,
      );
    if (kind === "add") return addColumn(change.after as Column, target);
    return alterColumn(
      change.before as Column,
      change.after as Column,
      context,
    );
  }
  if (object === "index") {
    if (kind === "drop")
      return result(
        "medium",
        "Dropping an index takes an exclusive lock and may slow queries.",
        false,
        false,
      );
    return result(
      "high",
      "Index construction scans rows and blocks writes.",
      false,
      true,
      kind === "add" ? "SHARE" : "ACCESS EXCLUSIVE",
    );
  }
  if (object === "constraint") {
    if (kind === "drop")
      return result(
        "medium",
        "Removing a constraint changes integrity guarantees and can remove a supporting index.",
        false,
        false,
      );
    const next = change.after as Constraint;
    const old = change.before as Constraint | undefined;
    if (
      old?.notValid &&
      JSON.stringify({ ...old, notValid: undefined }) === JSON.stringify(next)
    )
      return result(
        "medium",
        "Validation scans existing rows while allowing writes.",
        false,
        true,
        "SHARE UPDATE EXCLUSIVE",
      );
    const lock =
      kind === "add" && next.kind === "ForeignKey"
        ? "SHARE ROW EXCLUSIVE"
        : "ACCESS EXCLUSIVE";
    if (next.notValid)
      return result(
        lock === "ACCESS EXCLUSIVE" ? "low" : "medium",
        "NOT VALID defers the historical row check.",
        false,
        false,
        lock,
      );
    return result(
      "high",
      "Validating a constraint or building a supporting index can block writes.",
      false,
      true,
      lock,
    );
  }
  if (object === "partition")
    return result(
      "critical",
      "Changing partition bounds can move rows or detach data. Check partition and parent locks.",
      "conditional",
      "conditional",
    );
  return result(
    "high",
    "Review storage and layout changes for rewrites and conflicting locks.",
    "conditional",
    "conditional",
  );
}
