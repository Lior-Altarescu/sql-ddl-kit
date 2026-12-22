import { MigrationReviewError } from "./review-error.js";
import { serialTransition } from "./pg-serial.js";
import { normalizeSchema } from "./normalize.js";
import { snapshot } from "./structure.js";
import {
  generate,
  parse,
  type Schema,
  type Target,
  type Constraint,
} from "sql-ddl-kit";
import type { Change } from "./analysis.js";

const literal = (s: string) =>
  "E'" + s.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";
const relation = (table: string[]) =>
  table.map((t) => '"' + t.replaceAll('"', '""') + '"').join(".");
function lookup(
  table: string[],
  key: Extract<Constraint, { columns: string[] } | { kind: "Check" }>,
  target: Target,
) {
  const name = relation(table);
  const columns = (
    list: string[],
    attr: string,
    rel: string,
  ) => `ARRAY(SELECT a.attname::pg_catalog.text FROM pg_catalog.unnest(c.${attr}) WITH ORDINALITY k(n,ord)
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.${rel} AND a.attnum = k.n ORDER BY k.ord) = ARRAY[${list.map(literal).join(", ")}]`;
  const fk =
    key.kind === "ForeignKey"
      ? `
    AND c.confrelid = ${literal(relation(key.table))}::pg_catalog.regclass
    AND ${columns(key.references, "confkey", "confrelid")}`
      : "";
  const check = key.kind === "Check";
  const temp = table.at(-1) === "__ddl_check" ? "__ddl_check2" : "__ddl_check";
  const setup = check
    ? `
  CREATE TEMP TABLE ${temp} (LIKE ${name}) ON COMMIT DROP;
  EXECUTE ${literal(generate([{ kind: "AlterTable", name: ["pg_temp", temp], ifExists: false, start: key.start, end: key.end, actions: [{ kind: "AddConstraint", constraint: key, start: key.start, end: key.end }] }], target))};`
    : "";
  const predicate = check
    ? `c.connoinherit = ${!!key.noInherit}
    AND c.convalidated = ${!key.notValid}
    AND pg_catalog.pg_get_expr(c.conbin,c.conrelid) = (
      SELECT pg_catalog.pg_get_expr(e.conbin,e.conrelid) FROM pg_catalog.pg_constraint e
      WHERE e.conrelid = 'pg_temp.${temp}'::pg_catalog.regclass AND e.contype = 'c')`
    : columns(key.columns, "conkey", "conrelid") + fk;
  const type = check
    ? "c"
    : key.kind === "PrimaryKey"
      ? "p"
      : key.kind === "Unique"
        ? "u"
        : "f";
  const block = `
DECLARE key_name pg_catalog.name;
BEGIN
  LOCK TABLE ${name} IN ACCESS EXCLUSIVE MODE;${setup}
  SELECT c.conname INTO STRICT key_name FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = ${literal(name)}::pg_catalog.regclass AND c.contype = '${type}'
    AND c.conparentid = 0
    AND ${predicate};${check ? "\n  DROP TABLE pg_temp." + temp + ";" : ""}
  EXECUTE pg_catalog.format('ALTER TABLE %s DROP CONSTRAINT %I', ${literal(name)}, key_name);
END;
`;
  let tag = "$ddl$";
  while (block.includes(tag)) tag = "$x" + tag.slice(1);
  return "DO " + tag + block + tag;
}

// Give unnamed keys private names only for offline replay. Resolve the real
// names under a lock at execution. INTO STRICT aborts on ambiguity or drift.
export function resolveKeys(
  before: Schema,
  changes: Change[],
  source: string,
  target: Target,
  transactional = false,
) {
  let normalized: Schema | undefined;
  const serial = new Map<string, string>();
  const insertions = new Map<number, string>();
  const replacements = new Map<string, (table: string[]) => string>();
  for (const change of changes) {
    if (change.object === "column" && change.kind === "alter") {
      const col = change.name![0];
      const table = before.getTable(change.table)!;
      if (
        table.partitionOf &&
        changes.some(
          (c) =>
            c.object === "column" &&
            JSON.stringify(c.table) ===
              JSON.stringify(table.partitionOf!.parent) &&
            c.name![0] === col &&
            JSON.stringify(c.after) === JSON.stringify(change.after),
        )
      )
        continue;
      const block = serialTransition(
        change.table,
        col,
        change.before as import("sql-ddl-kit").Column,
        change.after as import("sql-ddl-kit").Column,
        transactional,
        [
          ...table.constraints,
          ...table.columns.flatMap((c) => c.constraints),
        ].some((c) => c.kind === "PrimaryKey" && c.columns.includes(col)),
      );
      if (block) serial.set(JSON.stringify([change.table, col]), block);
    }
    if (change.object !== "constraint" || change.kind !== "drop" || change.name)
      continue;
    const key = change.before as Constraint;
    if (
      key.kind !== "PrimaryKey" &&
      key.kind !== "Unique" &&
      key.kind !== "Check" &&
      key.kind !== "ForeignKey"
    )
      continue;
    normalized ??= normalizeSchema(before, target);
    const t = normalized.getTable(change.table)!;
    const matches = [
      ...t.constraints,
      ...t.columns.flatMap((c) => c.constraints),
    ].filter(
      (c) =>
        !c.name &&
        c.kind === key.kind &&
        JSON.stringify(snapshot(c)) === JSON.stringify(snapshot(key)),
    );
    if (matches.length !== 1)
      throw new MigrationReviewError("Ambiguous unnamed key");
    const offset = matches[0].start.offset;
    const existing = insertions.get(offset);
    if (existing) {
      key.name = existing;
      continue;
    }
    const name = "__ddl_key_" + insertions.size;
    if (source.toLowerCase().includes(name))
      throw new MigrationReviewError("Private key marker conflict");
    insertions.set(offset, name);
    const definition = { ...key };
    replacements.set(name, (table) => lookup(table, definition, target));
    key.name = name;
  }
  for (const [offset, name] of [...insertions].sort(([a], [b]) => b - a))
    source =
      source.slice(0, offset) +
      'CONSTRAINT "' +
      name +
      '" ' +
      source.slice(offset);
  function resolve(sql: string) {
    if (!replacements.size && !serial.size) return sql;
    for (const stmt of parse(sql, target).reverse()) {
      if (stmt.kind !== "AlterTable") continue;
      const action = stmt.actions[0];
      if (action?.kind === "AlterType") {
        const id = JSON.stringify([stmt.name, action.name]);
        const block = serial.get(id);
        if (block) {
          serial.delete(id);
          sql =
            sql.slice(0, stmt.start.offset) +
            block +
            sql.slice(stmt.end.offset);
        }
        continue;
      }
      if (action?.kind !== "DropConstraint") continue;
      const block = replacements.get(action.name)?.(stmt.name);
      if (block) {
        replacements.delete(action.name);
        sql =
          sql.slice(0, stmt.start.offset) + block + sql.slice(stmt.end.offset);
      }
    }
    if (replacements.size || serial.size)
      throw new MigrationReviewError("Unresolved unnamed key");
    return sql;
  }
  return { source, resolve };
}
