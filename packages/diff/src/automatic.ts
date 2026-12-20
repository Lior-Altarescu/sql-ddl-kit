import type { Schema, Target } from "sql-ddl-kit";
import type { AssessedChange } from "./analysis.js";
import { summarize } from "./risk/index.js";

const id = (table: string[], name: string) => JSON.stringify([table, name]);
export type Moves = Map<string, string[]>;

export function reviewReason(changes: AssessedChange[], pg: boolean) {
  let reason: string | undefined;
  for (const c of changes) {
    if (pg && c.object === "columnOrder") {
      reason =
        "PostgreSQL cannot reorder existing columns in place. SQL withheld. Use an explicit SELECT list for presentation order.";
      c.risk.reasons = [reason];
    }
  }
  return reason;
}

// Keep one logical entry for edits to the same column. The renderer can
// choose a different physical move from the one suggested by an ordinal.
function editKinds(
  c: Extract<AssessedChange, { object: "column"; kind: "alter" }>,
) {
  const result: ("type" | "attributes")[] = [];
  if (JSON.stringify(c.before.dataType) !== JSON.stringify(c.after.dataType))
    result.push("type");
  if (
    !result.length ||
    JSON.stringify(c.before.constraints) !== JSON.stringify(c.after.constraints)
  )
    result.push("attributes");
  return result;
}

export function combineColumnChanges(
  changes: AssessedChange[],
  moves: Moves,
  source: Schema,
  target: Target,
) {
  // Ordinary InnoDB tables allow writes during a position rebuild.
  // Leave specialized indexes and FK-dependent operations conditional.
  function ordinary(table: string[]) {
    const t = source.getTable(table)!;
    return (
      target.dialect === "mysql" &&
      /^innodb$/i.test(t.options.ENGINE) &&
      !t.temporary &&
      !t.partitionBy &&
      !source.relationships.length &&
      !source.indexes.some((i) => i.fulltext || i.spatial)
    );
  }

  const edits = new Map<
    string,
    Extract<AssessedChange, { object: "column"; kind: "alter" }>
  >();
  for (const c of changes) {
    if (c.object === "columnOrder" && ordinary(c.table))
      c.risk.table_locks = "none";
    if (c.object === "column" && c.kind === "alter")
      edits.set(id(c.table, c.name[0]), c);
  }
  const result: AssessedChange[] = [];
  for (const c of changes) {
    const moved =
      c.object === "columnOrder" && moves.get(JSON.stringify(c.table));
    if (!moved) {
      result.push(c);
      continue;
    }
    for (const name of moved) {
      const key = id(c.table, name);
      const current = edits.get(key);
      if (!current) {
        result.push({ ...c, name: [name], changes: ["position"] });
        continue;
      }
      current.changes = [...editKinds(current), "position"];
      const primary = current.risk;
      primary.level = summarize([current, c]).risk!;
      primary.reasons.push(...c.risk.reasons);
      if (primary.algorithm !== "COPY" && primary.algorithm !== null) {
        primary.algorithm = c.risk.algorithm;
        primary.table_locks = c.risk.table_locks;
      }
    }
  }
  return result;
}
