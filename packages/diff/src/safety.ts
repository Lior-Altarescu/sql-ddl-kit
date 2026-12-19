import {
  generate,
  type Column,
  type CreateIndex,
  type Schema,
  type Target,
  type AlterTable,
} from "sql-ddl-kit";
import type { Change } from "./index.js";

export type Rename =
  | { object: "table"; from: string[]; to: string[] }
  | { object: "column"; table: string[]; from: string; to: string };

export type RenameSuggestion = Rename & { score: number; ambiguous: boolean };
interface ChangeRisk {
  risk: "low" | "operational" | "data-dependent" | "destructive";
  reason: string;
}

const key = (path: string[]) => JSON.stringify(path);
const scope = (path: string[]) => key(path.slice(0, -1));
const tables = (model: Schema) =>
  new Map(model.tables.map((t) => [key(t.name), t]));

// Names must match the original model exactly. Never infer a rename from a suggestion.
export function planRenames(
  before: Schema,
  after: Schema,
  target: Target,
  renames: readonly Rename[],
): { sql: string; changes: Change[] } {
  const left = tables(before),
    right = tables(after);
  const moved = new Map<string, string[]>();
  const sources = new Set<string>(),
    destinations = new Set<string>();
  const statements: AlterTable[] = [];
  const changes: Change[] = [];
  // A destination must be new and the old name absent in the target. This
  // excludes chains and swaps, which need an explicit intermediate migration.
  function reserve(from: string, to: string) {
    if (sources.has(from) || destinations.has(to))
      throw new Error("Ambiguous rename mapping");
    sources.add(from);
    destinations.add(to);
  }
  for (const r of renames) {
    if (r.object !== "table") continue;
    const from = key(r.from),
      to = key(r.to);
    const old = left.get(from);
    if (
      !old ||
      old.temporary ||
      !right.has(to) ||
      left.has(to) ||
      right.has(from) ||
      scope(r.from) !== scope(r.to)
    )
      throw new Error("Invalid table rename mapping");
    reserve(from, to);
    moved.set(from, r.to);
    const { start, end } = old;
    // PostgreSQL RENAME TO only accepts an unqualified destination.
    statements.push({
      kind: "AlterTable",
      name: old.name,
      ifExists: false,
      start,
      end,
      actions: [
        {
          kind: "RenameTable",
          to: target.dialect === "postgresql" ? r.to.slice(-1) : r.to,
          start,
          end,
        },
      ],
    });
    changes.push({
      kind: "rename",
      object: "table",
      table: [...r.to],
      previousName: [...r.from],
    });
  }
  for (const r of renames) {
    if (r.object === "table") continue;
    if (r.object !== "column") throw new Error("Invalid rename object");
    const old = left.get(key(r.table));
    const table = moved.get(key(r.table)) ?? r.table;
    const next = right.get(key(table));
    const matches = (a: string, b: string) =>
      target.dialect === "mysql"
        ? a.toLowerCase() === b.toLowerCase()
        : a === b;
    if (
      !old ||
      old.temporary ||
      !next ||
      !old.columns.some((c) => c.name === r.from) ||
      !next.columns.some((c) => c.name === r.to) ||
      old.columns.some((c) => matches(c.name, r.to)) ||
      next.columns.some((c) => matches(c.name, r.from))
    )
      throw new Error("Invalid column rename mapping");
    reserve(JSON.stringify([r.table, r.from]), JSON.stringify([table, r.to]));
    const { start, end } = old;
    statements.push({
      kind: "AlterTable",
      name: table,
      ifExists: false,
      start,
      end,
      actions: [{ kind: "RenameColumn", name: r.from, to: r.to, start, end }],
    });
    changes.push({
      kind: "rename",
      object: "column",
      table: [...table],
      name: [r.to],
      previousName: [r.from],
    });
  }
  return { sql: generate(statements, target), changes };
}

function typeKey(column: Column) {
  const t = column.dataType;
  return JSON.stringify([
    t.builtIn ? t.name.toLowerCase() : t.name,
    t.arguments,
    t.modifiers,
    t.dimensions,
  ]);
}

// Compare column signatures within the same namespace. Return all plausible
// candidates, marking ambiguity in both directions instead of choosing a winner.
export function suggestRenames(
  before: Schema,
  after: Schema,
): RenameSuggestion[] {
  const left = tables(before),
    right = tables(after);
  const candidates: RenameSuggestion[] = [];
  const counts = new Map<string, number>();
  const id = (r: Rename, side: "from" | "to") =>
    JSON.stringify([
      r.object,
      side,
      r.object === "column" ? r.table : null,
      r[side],
    ]);
  function suggest(r: Rename, score: number) {
    candidates.push({ ...r, score, ambiguous: false });
    for (const side of ["from", "to"] as const) {
      const k = id(r, side);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const addedTables = [...right].filter(([name]) => !left.has(name));
  for (const [name, old] of left) {
    const next = right.get(name);
    if (!next) {
      const signatures = new Set(
        old.columns.map((c) => JSON.stringify([c.name, typeKey(c)])),
      );
      for (const [, added] of addedTables) {
        if (scope(old.name) !== scope(added.name)) continue;
        const common = added.columns.filter((c) =>
          signatures.has(JSON.stringify([c.name, typeKey(c)])),
        ).length;
        const score =
          (2 * common) / (old.columns.length + added.columns.length);
        if (score >= 0.75)
          suggest(
            { object: "table", from: [...old.name], to: [...added.name] },
            score,
          );
      }
      continue;
    }
    const existing = new Set(old.columns.map((c) => c.name)),
      retained = new Set(next.columns.map((c) => c.name));
    const added = next.columns.filter((c) => !existing.has(c.name));
    for (const col of old.columns) {
      if (retained.has(col.name)) continue;
      for (const replacement of added) {
        if (typeKey(col) !== typeKey(replacement)) continue;
        const shape = (c: Column) =>
          c.constraints
            .map((k) => k.kind)
            .sort()
            .join(",");
        suggest(
          {
            object: "column",
            table: [...old.name],
            from: col.name,
            to: replacement.name,
          },
          shape(col) === shape(replacement) ? 1 : 0.8,
        );
      }
    }
  }
  for (const c of candidates)
    c.ambiguous =
      counts.get(id(c, "from"))! > 1 || counts.get(id(c, "to"))! > 1;
  return candidates.sort((a, b) => b.score - a.score);
}

// Compare capacity, not display width. Signedness can remove valid values
// even when the destination occupies more bytes.
const integerWidths = new Map([
  ["tinyint", 8],
  ["smallint", 16],
  ["mediumint", 24],
  ["int", 32],
  ["bigint", 64],
]);
export function losesNumericRange(
  a: Column["dataType"],
  b: Column["dataType"],
) {
  const first = a.name.toLowerCase(),
    last = b.name.toLowerCase();
  const width = integerWidths.get(first),
    nextWidth = integerWidths.get(last);
  if (width && nextWidth) {
    const unsigned = (t: Column["dataType"]) =>
      t.modifiers.some((m) => /^(unsigned|zerofill)$/i.test(m));
    return (
      width > nextWidth ||
      (!unsigned(a) && unsigned(b)) ||
      (width === nextWidth && unsigned(a) && !unsigned(b))
    );
  }
  if (
    !/^(numeric|decimal)$/.test(first) ||
    first !== last ||
    !b.arguments.length
  )
    return false;
  if (!a.arguments.length) return true;
  const [precision, scale = 0] = a.arguments.map(Number),
    [newPrecision, newScale = 0] = b.arguments.map(Number);
  return newScale < scale || newPrecision - newScale < precision - scale;
}

export function describeChange(change: Change): ChangeRisk {
  const { object, kind } = change;
  const risk = (risk: ChangeRisk["risk"], reason: string) => ({
    risk,
    reason,
  });
  if (kind === "rename")
    return risk(
      "operational",
      "Explicit rename may break external references and requires a lock.",
    );
  if (
    ["sequence", "enum", "domain", "view"].includes(object) &&
    kind === "drop"
  )
    return risk(
      "destructive",
      "Dropping this object removes its identity, ownership, grants and possibly sequence state. Check external dependencies.",
    );
  if (object === "enum" && kind === "alter") {
    const old = (change.before as { values: string[] }).values;
    const desired = (change.after as { values: string[] }).values;
    const labels = new Set(old);
    if (
      JSON.stringify(desired.filter((v) => labels.has(v))) ===
      JSON.stringify(old)
    )
      return risk(
        "data-dependent",
        "Commit new enum labels before using them. Removing a label later may require replacing the type.",
      );
  }
  if (object === "extension" && kind !== "add")
    return risk(
      "destructive",
      kind === "drop"
        ? "RESTRICT protects external dependents. Extension-owned data and objects will be removed."
        : "Verify installed extension versions and update paths on the target. UPDATE without TO uses the server default and can run extension scripts.",
    );
  if ((object === "enum" || object === "domain") && kind === "alter")
    return risk(
      "destructive",
      "Replacement creates a new object identity. Restore ownership and grants and review all dependencies.",
    );
  if (object === "view" && kind === "alter")
    return risk(
      "data-dependent",
      "Review changed view results and privileges with dependent applications.",
    );
  if (
    ["namespace", "extension", "enum", "sequence", "domain", "view"].includes(
      object,
    )
  )
    return risk(
      "data-dependent",
      "Check privileges, namespace resolution and dependencies before creating a schema object.",
    );
  if (object === "partition")
    return risk(
      "destructive",
      "Changing partition boundaries may discard or move existing rows.",
    );
  if (object === "index") {
    const index = (change.after ?? change.before) as CreateIndex;
    if (index.unique || (change.before as CreateIndex | undefined)?.unique)
      return risk(
        "data-dependent",
        "Changing uniqueness requires checking existing rows and dependent keys.",
      );
    if (kind === "add")
      return risk(
        "operational",
        "Index creation may lock the table and consume disk space.",
      );
    return risk(
      "operational",
      "Replacing or removing an index may break dependent keys or query plans.",
    );
  }
  if (object === "constraint")
    return risk(
      "data-dependent",
      "Check existing rows, dependent keys and the resulting integrity guarantees.",
    );
  if (object === "columnOrder")
    return risk(
      "operational",
      "Changing column order can break positional consumers.",
    );
  if (object === "option")
    return risk(
      "data-dependent",
      "Storage or encoding changes may rewrite existing data.",
    );
  if (kind === "drop")
    return risk(
      "destructive",
      "Dropping a " +
        object +
        " removes stored data and may represent a rename.",
    );
  if (object === "table") {
    if (kind === "add")
      return risk(
        "low",
        "Creates a new table without replacing existing rows.",
      );
    return risk(
      "data-dependent",
      "Review changes to table settings and constraints.",
    );
  }
  const next = change.after as Column;
  if (kind === "add") {
    if (
      !next.dataType.builtIn ||
      /^(smallserial|bigserial|serial)$/i.test(next.dataType.name)
    )
      return risk(
        "data-dependent",
        "Review implicit defaults, identity behavior and constraints supplied by the type.",
      );
    if (next.constraints.some((c) => c.kind !== "Null"))
      return risk(
        "data-dependent",
        "Review column constraints and how existing rows will be populated.",
      );
    return risk("low", "Adds a nullable column without a backfill.");
  }
  const old = change.before as Column;
  const a = old.dataType,
    b = next.dataType;
  if (a.builtIn && b.builtIn && losesNumericRange(a, b))
    return risk(
      "destructive",
      "A narrower numeric range or reduced scale can reject, round or truncate existing values.",
    );
  if (
    a.builtIn &&
    b.builtIn &&
    a.name.toLowerCase() === b.name.toLowerCase() &&
    /^(?:var)?(?:char|binary)$|^character varying$/i.test(a.name)
  ) {
    const width = Number(a.arguments[0] ?? Infinity),
      newWidth = Number(b.arguments[0]);
    if (newWidth < width)
      return risk(
        "destructive",
        "Narrowing the column may truncate values or reject rows.",
      );
    if (
      newWidth > width &&
      JSON.stringify({ ...old, dataType: { ...a, arguments: b.arguments } }) ===
        JSON.stringify(next)
    )
      return risk(
        "low",
        "Increasing the declared length may still require a table rewrite.",
      );
  }
  return risk(
    "data-dependent",
    "Validate conversions, generated expressions and nullability against existing rows.",
  );
}
