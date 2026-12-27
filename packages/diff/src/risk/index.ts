import { listAppendOffset, partitionNamesOnly } from "../mysql-partitions.js";
import type { Column, Schema, Target } from "sql-ddl-kit";
import type { Change, AssessedChange } from "../index.js";
import { describeChange } from "../safety.js";
import { mysqlRisk } from "./mysql.js";
import { postgresRisk } from "./postgresql.js";
import {
  type RiskAssessment,
  type RiskContext,
  type Profile,
  TableLocks,
  RiskLevel,
} from "./types.js";

function classify(
  change: Change,
  target: Target | undefined,
  ctx: RiskContext,
  description: ReturnType<typeof describeChange>,
): Profile {
  const { kind, object } = change;
  const pg = target?.dialect === "postgresql";
  const destructive =
    kind === "drop" && (object === "column" || object === "table");
  const metadata: Profile = {
    level: "low",
    reasons: [description.reason],
    algorithm: null,
    lock: pg ? "ACCESS EXCLUSIVE" : "METADATA",
    tableRebuild: false,
    tableScan: false,
    concurrentReads: !pg,
    concurrentWrites: !pg,
  };
  if (!target)
    return {
      ...metadata,
      level: description.risk === "destructive" ? "critical" : "high",
      reasons: [
        ...metadata.reasons,
        "Dialect omitted. Review the target engine before deployment.",
      ],
      lock: null,
      tableRebuild: "conditional",
      tableScan: "conditional",
      concurrentReads: "conditional",
      concurrentWrites: "conditional",
    };
  if (kind === "rename") return metadata;
  if (object === "table" && kind === "drop")
    return {
      ...metadata,
      level: "critical",
      concurrentReads: false,
      concurrentWrites: false,
    };
  if (object === "table" && kind === "add")
    return {
      ...metadata,
      lock: null,
      concurrentReads: true,
      concurrentWrites: true,
      reasons: [
        ...metadata.reasons,
        "New table. Foreign keys may also lock referenced tables.",
      ],
    };
  if (
    [
      "column",
      "index",
      "constraint",
      "option",
      "columnOrder",
      "partition",
    ].includes(object)
  ) {
    const risk =
      target.dialect === "mysql"
        ? mysqlRisk(change, target, ctx)
        : postgresRisk(change, target, ctx);
    if (destructive)
      return {
        ...risk,
        level: "critical",
        reasons: [...new Set([description.reason, ...risk.reasons])],
      };
    return risk;
  }
  return {
    ...metadata,
    level: description.risk === "destructive" ? "critical" : "high",
    lock: null,
    reasons: [
      ...metadata.reasons,
      "Review dependent objects, grants and storage behavior before deployment.",
    ],
    concurrentReads: "conditional",
    concurrentWrites: "conditional",
    tableScan: "conditional",
    tableRebuild: "conditional",
  };
}

export function assessRisk(
  change: Change,
  target?: Target,
  context: RiskContext = {},
): RiskAssessment {
  return evaluate(change, target, context).risk;
}

export function assessChanges(
  changes: Change[],
  before: Schema,
  target: Target | undefined,
  context: RiskContext & { structuredStatements?: boolean } = {},
): AssessedChange[] {
  const indexes = new Map<string, Schema["indexes"]>();
  for (const idx of before.indexes) {
    const key = JSON.stringify(idx.table);
    const list = indexes.get(key) ?? [];
    list.push(idx);
    indexes.set(key, list);
  }
  const assessed = changes.map((change) =>
    evaluate(change, target, {
      ...context,
      table: before.getTable(change.table),
      indexes: indexes.get(JSON.stringify(change.table)) ?? [],
    }),
  );
  if (target?.dialect === "mysql") {
    // A single DROP + ADD PRIMARY KEY uses the replacement's rebuild path.
    const additions = new Map<string, RiskAssessment>();
    for (const c of assessed)
      if (
        c.object === "constraint" &&
        c.kind === "add" &&
        c.after.kind === "PrimaryKey"
      )
        additions.set(JSON.stringify(c.table), c.risk);
    for (const c of assessed)
      if (
        c.object === "constraint" &&
        c.kind === "drop" &&
        c.before.kind === "PrimaryKey"
      )
        c.risk = additions.get(JSON.stringify(c.table)) ?? c.risk;
  }
  return assessed;
}

function generatedExpression(column: unknown) {
  return JSON.stringify(
    (column as Column).constraints.find((c) => c.kind === "Generated"),
  );
}

function evaluate(
  change: Change,
  target: Target | undefined,
  context: RiskContext & { structuredStatements?: boolean },
): AssessedChange {
  const description = describeChange(change);
  const p = classify(change, target, context, description);
  const engineNeeded =
    target?.dialect === "mysql" &&
    !context.table?.options.ENGINE &&
    change.kind !== "rename" &&
    ["column", "index", "constraint", "columnOrder"].includes(change.object);
  const locks =
    p.concurrentReads === "conditional" || p.concurrentWrites === "conditional"
      ? null
      : !p.concurrentReads
        ? TableLocks.READS_AND_WRITES_BLOCKED
        : p.concurrentWrites
          ? TableLocks.NONE
          : TableLocks.WRITES_BLOCKED;
  const namesOnly = target?.dialect === "mysql" && partitionNamesOnly(change);
  if (namesOnly)
    p.reasons.unshift(
      "Only partition names changed. Applying this change can rebuild the table.",
    );
  const risk: RiskAssessment = {
    ...(namesOnly && { partitionNamesOnly: true as const }),
    level:
      engineNeeded && (p.level === "medium" || p.level === "low")
        ? "high"
        : p.level,
    reasons: engineNeeded
      ? [
          "The table engine is unspecified. The following rules describe InnoDB.",
          ...p.reasons,
        ]
      : p.reasons,
    ...(target?.dialect === "postgresql"
      ? {
          table_rewrite:
            p.tableRebuild === "conditional" ? null : p.tableRebuild,
        }
      : target?.dialect === "mysql"
        ? {
            algorithm:
              engineNeeded || p.algorithm === "DEFAULT" ? null : p.algorithm,
          }
        : {}),
    table_locks: engineNeeded ? null : locks,
    ...(context.structuredStatements &&
      target?.dialect === "mysql" && {
        requiresTableRebuild:
          engineNeeded || p.tableRebuild === "conditional"
            ? null
            : p.tableRebuild,
        requiresExclusiveLock:
          engineNeeded || p.concurrentReads === "conditional"
            ? null
            : !p.concurrentReads,
        dataLoss:
          change.object === "partition"
            ? change.kind !== "drop" && !listAppendOffset(change)
            : description.risk === "destructive" ||
              p.mayLoseData === true ||
              (change.object === "column" &&
                change.kind === "alter" &&
                generatedExpression(change.before) !==
                  generatedExpression(change.after)),
      }),
  };
  // compareStructure records each definition according to its object and kind.
  return { ...change, risk } as AssessedChange;
}

export function summarize(changes: readonly AssessedChange[]) {
  const risk =
    [RiskLevel.CRITICAL, RiskLevel.HIGH, RiskLevel.MEDIUM, RiskLevel.LOW].find(
      (level) => changes.some((change) => change.risk.level === level),
    ) ?? null;
  return { risk };
}
