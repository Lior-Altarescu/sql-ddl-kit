import { MigrationReviewError } from "./review-error.js";
import {
  generate,
  validateSchema,
  type Schema,
  type Statement,
  type MysqlTarget,
  type PartitionBy,
} from "sql-ddl-kit";
import type { Change } from "./analysis.js";

// Compare the span-free structural snapshots. Only a strict suffix can be
// appended without replacing existing partition definitions or changing keys.
export function listAppendOffset(change: Change) {
  if (
    !change.before ||
    !change.after ||
    change.object !== "partition" ||
    change.kind !== "alter" ||
    change.name?.[0] !== "partitionBy"
  )
    return;
  const { partitions: old, ...before } = change.before as PartitionBy;
  const { partitions: next, ...after } = change.after as PartitionBy;
  if (
    before.strategy !== "list" ||
    before.columns ||
    before.subpartition ||
    before.count ||
    !old?.length ||
    !next ||
    next.length <= old.length ||
    JSON.stringify(before) !== JSON.stringify(after) ||
    JSON.stringify(old) !== JSON.stringify(next.slice(0, old.length))
  )
    return;
  return old.length;
}

// MySQL checks partition dependencies at each ALTER boundary. Replay only
// the affected table so unrelated objects and statements stay out of scope.
export function checkPartitionSteps(
  before: Schema,
  statements: Statement[],
  target: MysqlTarget,
) {
  const histories = new Map<
    string,
    { steps: Statement[]; partitioned: boolean }
  >();
  for (const s of statements) {
    if (s.kind !== "AlterTable" || s.partitionBy === undefined) continue;
    const table = before.getTable(s.name);
    if (table)
      histories.set(JSON.stringify(s.name), {
        steps: [table],
        partitioned: !!table.partitionBy,
      });
  }
  if (!histories.size) return;
  for (const index of before.indexes)
    if (!index.inline)
      histories.get(JSON.stringify(index.table))?.steps.push(index);
  for (const s of statements) {
    const name =
      s.kind === "AlterTable"
        ? s.name
        : s.kind === "CreateIndex" || s.kind === "DropIndex"
          ? s.table
          : undefined;
    if (!name) continue;
    const history = histories.get(JSON.stringify(name));
    if (!history) continue;
    history.steps.push(s);
    if (s.kind === "AlterTable" && s.partitionBy !== undefined)
      history.partitioned = s.partitionBy !== null;
    if (!history.partitioned) continue;
    const issue = validateSchema(
      generate(history.steps, target),
      target,
    ).diagnostics.find((d) =>
      [
        "PARTITION_UNIQUE_KEY",
        "UNKNOWN_PARTITION_KEY",
        "PARTITION_KEY_TYPE",
        "MISSING_PARTITION_KEY",
      ].includes(d.code),
    );
    if (issue) throw new MigrationReviewError(issue.message, issue.table);
  }
}

// Input snapshots already omit spans and normalize inherited options.
export function partitionNamesOnly(change: Change) {
  if (
    change.object !== "partition" ||
    change.kind !== "alter" ||
    change.name?.[0] !== "partitionBy"
  )
    return false;
  const a = change.before as PartitionBy,
    b = change.after as PartitionBy;
  if (!a?.partitions || !b?.partitions) return false;
  const withoutNames = (by: PartitionBy) =>
    JSON.stringify({
      ...by,
      partitions: by.partitions!.map(({ name, ...part }) => part),
    });
  return (
    a.partitions.some((p, i) => p.name !== b.partitions![i]?.name) &&
    withoutNames(a) === withoutNames(b)
  );
}
