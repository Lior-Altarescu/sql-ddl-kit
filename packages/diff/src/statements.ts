import { parse, type MysqlTarget } from "sql-ddl-kit";
import {
  ddl,
  compareSchemas,
  type AssessedChange,
  type SchemaInput,
} from "./analysis.js";
import { summarize } from "./risk/index.js";

function aggregate(values: (boolean | null | undefined)[]) {
  return values.includes(true)
    ? true
    : values.every((v) => v === false)
      ? false
      : null;
}

export function dimensions(
  risks: (Pick<
    AssessedChange["risk"],
    "algorithm" | "dataLoss" | "requiresTableRebuild" | "requiresExclusiveLock"
  > & { requiresManualReview?: boolean })[],
  reviewOnly: boolean,
) {
  const algorithms = new Set(risks.map((r) => r.algorithm));
  const dataLoss = risks.some((r) => r.dataLoss);
  return {
    dataLoss,
    requiresManualReview:
      reviewOnly || dataLoss || risks.some((r) => r.requiresManualReview),
    requiresTableRebuild: aggregate(risks.map((r) => r.requiresTableRebuild)),
    requiresExclusiveLock: aggregate(risks.map((r) => r.requiresExclusiveLock)),
    algorithm: algorithms.size === 1 ? risks[0].algorithm : null,
  };
}

// The renderer may split a replacement, or bundle multiple changes. Compare
// the intermediate schemas to associate each statement with its own effects.
export function mysqlStatements(
  source: SchemaInput,
  sql: string,
  changes: AssessedChange[],
  target: MysqlTarget,
  reviewOnly: boolean,
  referenceSchema?: SchemaInput,
) {
  const nodes = parse(sql, target);
  let before = ddl(source, target, referenceSchema);
  return nodes.map((node, i) => {
    const text = sql.slice(node.start.offset, node.end.offset) + ";";
    const after = before + "\n;\n" + text;
    // Explicit renames form a one-to-one prefix in planRenames.
    const local =
      nodes.length === 1
        ? changes
        : changes[i]?.kind === "rename"
          ? [changes[i]]
          : compareSchemas(before, after, target, {
              structuredStatements: true,
            });
    before = after;
    // MySQL retains implicit NOT NULL after DROP PRIMARY KEY. The model
    // already considers the column nullable before the corrective MODIFY.
    if (!local.length && node.kind === "AlterTable") {
      return {
        sql: text,
        table: node.name.join("."),
        command: "ALTER",
        reviewOnly,
        changes: node.actions
          .filter((a) => a.kind === "ModifyColumn")
          .map((a) => ({
            kind: "alter" as const,
            object: "column" as const,
            name: a.column.name,
          })),
        risk: {
          level: "high" as const,
          algorithm: null,
          dataLoss: false,
          requiresTableRebuild: null,
          requiresExclusiveLock: null,
          requiresManualReview: true,
        },
      };
    }
    return {
      sql: text,
      table: local[0].table.join("."),
      command: text.split(" ", 1)[0],
      reviewOnly,
      changes: local.map(({ kind, object, name }) => ({
        kind,
        object,
        name: name?.join("."),
      })),
      risk: {
        level: summarize(local).risk,
        ...(local.length === 1 &&
          local[0].risk.partitionNamesOnly && {
            partitionNamesOnly: true as const,
          }),
        ...dimensions(
          local.map((c) => c.risk),
          reviewOnly,
        ),
      },
    };
  });
}
