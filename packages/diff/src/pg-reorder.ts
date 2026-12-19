import { inputModel } from "./prepared.js";
import type { Target } from "sql-ddl-kit";
import type { AssessedChange, DiffOptions } from "./analysis.js";
const quote = (name: string[]) =>
  name.map((x) => '"' + x.replaceAll('"', '""') + '"').join(".");
const strip = (k: string, v: unknown) =>
  k === "start" || k === "end" ? undefined : v;

// An inserted middle column can be appended after removing a trailing
// nullable column, but only if no value or dependent structure is lost.
export function reorderNullColumns(
  source: string,
  desired: string,
  target: Target,
  requests: readonly { table: string[]; columns: string[] }[],
  options: DiffOptions = {},
) {
  const a = inputModel(source, target, options),
    b = inputModel(desired, target, options);
  const drops: AssessedChange[] = [];
  const guards = ["SET LOCAL row_security = off;"],
    sql: string[] = [];
  const seen = new Set<string>();
  for (const { table, columns } of requests) {
    const old = a.getTable(table),
      next = b.getTable(table),
      name = quote(table);
    if (
      !old ||
      !next ||
      quote(old.name) !== name ||
      quote(next.name) !== name ||
      old.partitionOf ||
      old.partitionBy ||
      old.temporary ||
      old.constraints.length ||
      a.indexes.some((i) => quote(i.table) === name) ||
      seen.has(name) ||
      !columns.length ||
      columns.length >= old.columns.length ||
      next.columns.length <= old.columns.length
    )
      throw Error(
        "Expected a plain, unindexed PostgreSQL table with inserted columns",
      );
    seen.add(name);
    const suffix = old.columns.slice(-columns.length);
    if (
      suffix.some((c, i) => c.name !== columns[i] || c.constraints.length) ||
      JSON.stringify(suffix, strip) !==
        JSON.stringify(next.columns.slice(-columns.length), strip)
    )
      throw Error("Select unchanged, unconstrained trailing columns in order");
    const predicate = columns
      .map((c) => quote([c]) + " IS DISTINCT FROM NULL")
      .join(" OR ");
    const body = `BEGIN
  IF EXISTS (SELECT FROM ${name} WHERE ${predicate}) THEN
    RAISE EXCEPTION 'Column reordering requires only null values';
  END IF;
END;`;
    let tag = "$check$";
    while (body.includes(tag)) tag = "$x" + tag.slice(1);
    guards.push(
      "LOCK TABLE " + name + " IN ACCESS EXCLUSIVE MODE;",
      "DO " + tag + body + tag + ";",
    );
    for (const col of columns) {
      sql.push(
        "ALTER TABLE ONLY " +
          name +
          " DROP COLUMN " +
          quote([col]) +
          " RESTRICT;",
      );
      drops.push({
        kind: "drop",
        object: "column",
        name: [col],
        before: suffix.find((c) => c.name === col)!,
        table,
        risk: {
          level: "critical",
          table_rewrite: false,
          table_locks: "reads_and_writes_blocked",
          reasons: [
            "Recreating a trailing column loses its identity, comments and grants. The transaction scans under lock and aborts if any value is present.",
          ],
        },
      });
    }
  }
  const drop = sql.join("\n");
  return {
    source:
      source +
      "\n;\n" +
      sql
        .map((statement) =>
          statement.replace("ALTER TABLE ONLY ", "ALTER TABLE "),
        )
        .join("\n"),
    guard: guards.join("\n"),
    drop,
    drops,
    selected: seen,
  };
}
