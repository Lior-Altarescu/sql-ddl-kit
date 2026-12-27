import type { PartitionBy } from "sql-ddl-kit";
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
