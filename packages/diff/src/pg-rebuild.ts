import { inputModel } from "./prepared.js";
import type { Target } from "sql-ddl-kit";
import type { AssessedChange, DiffOptions } from "./analysis.js";

const quote = (name: string[]) =>
  name.map((n) => '"' + n.replaceAll('"', '""') + '"').join(".");
const literal = (value: string) =>
  "E'" + value.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";

// Restrict this operation to explicitly selected changed tables and
// their partitions. Do not turn an arbitrary rendering failure into DROP.
export function emptyRebuild(
  source: string,
  desired: string,
  target: Target,
  names: readonly string[][],
  options: DiffOptions = {},
) {
  const before = inputModel(source, target, options),
    after = inputModel(desired, target, options);
  const selected = new Set(names.map(quote));
  const roots: string[] = [];
  const drops: AssessedChange[] = [];
  for (const path of names) {
    const old = before.getTable(path),
      next = after.getTable(path);
    const removedChild =
      old?.partitionOf && selected.has(quote(old.partitionOf.parent));
    const replacedParent =
      old?.partitionBy &&
      after.tables.some(
        (leaf) =>
          (leaf.partitionBy && leaf.name.at(-1) === old.name.at(-1)) ||
          (leaf.partitionOf &&
            selected.has(quote(leaf.name)) &&
            JSON.stringify(before.getTable(leaf.name)?.partitionOf?.parent) ===
              JSON.stringify(path) &&
            quote(leaf.partitionOf.parent) !== quote(path)),
      );
    if (
      !old ||
      quote(old.name) !== quote(path) ||
      old.temporary ||
      (!next
        ? !removedChild &&
          !replacedParent &&
          !after.tables.some(
            (t) =>
              selected.has(quote(t.name)) && t.name.at(-1) === old.name.at(-1),
          )
        : next.temporary ||
          (!removedChild &&
            JSON.stringify(old, strip) === JSON.stringify(next, strip)))
    )
      throw Error(
        "Rebuild requires a changed partition layout or table definition",
      );
    if (!old.partitionOf || !selected.has(quote(old.partitionOf.parent)))
      roots.push(quote(old.name));
    drops.push({
      kind: "drop",
      object: "table",
      table: old.name,
      risk: {
        level: "critical",
        table_locks: "reads_and_writes_blocked",
        table_rewrite: true,
        reasons: [
          "Recreating an empty table replaces its identity, grants, triggers and owned sequence state. The transaction rejects existing rows and unlisted partitions.",
        ],
      },
    });
  }
  for (const t of before.tables) {
    if (
      t.partitionOf &&
      selected.has(quote(t.partitionOf.parent)) &&
      !selected.has(quote(t.name))
    )
      throw Error("Include every existing partition in rebuildEmptyTables");
  }
  if (names.length !== selected.size)
    throw Error("Duplicate table in rebuildEmptyTables");
  const list = roots.join(", ");
  const allowed = [...selected]
    .map((n) => literal(n) + "::pg_catalog.regclass")
    .join(", ");
  const body = `
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_inherits
             WHERE inhparent IN (${allowed}) AND inhrelid NOT IN (${allowed})) THEN
    RAISE EXCEPTION 'Unexpected child relation during table rebuild';
  END IF;
  IF ${roots.map((n) => "EXISTS (SELECT 1 FROM " + n + ")").join(" OR ")} THEN
    RAISE EXCEPTION 'Table rebuild requires empty tables';
  END IF;
END;
`;
  let tag = "$empty$";
  while (body.includes(tag)) tag = "$x" + tag.slice(1);
  const guard =
    "SET LOCAL row_security = off;\nLOCK TABLE " +
    list +
    " IN ACCESS EXCLUSIVE MODE;\nDO " +
    tag +
    body +
    tag +
    ";";
  const drop = "DROP TABLE " + list + " RESTRICT;";
  return { source: source + "\n;\n" + drop, guard, drop, drops, selected };
}
function strip(key: string, value: unknown) {
  return key === "start" || key === "end" ? undefined : value;
}
