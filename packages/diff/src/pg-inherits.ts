import { parse, tokenize, type Target, type Schema } from "sql-ddl-kit";

const key = (name: string[]) => JSON.stringify(name);
function reject(): never {
  throw Error(
    "Changing PostgreSQL inheritance requires a complete empty-tree rebuild or manual review",
  );
}

// Keep inherited attributes out of the child definition. PostgreSQL copies them
// from the parent. Only support one-level, local, single-parent declarations.
export function extractInheritance(sql: string, target: Target) {
  const parents = new Map<string, string[]>();
  const tokens = tokenize(sql, target);
  let start = 0,
    last = 0,
    base = "";
  for (const [i, t] of tokens.entries()) {
    if (t.text === ";") start = t.end.offset;
    if (
      t.kind !== "word" ||
      t.text.toLowerCase() !== "inherits" ||
      tokens[i - 1]?.text !== ")"
    )
      continue;
    const name = tokens[i + 2];
    if (
      tokens[i + 1]?.text !== "(" ||
      !name ||
      !["word", "identifier"].includes(name.kind) ||
      tokens[i + 3]?.text !== ")" ||
      (tokens[i + 4] && tokens[i + 4].text !== ";")
    )
      reject();
    const child = parse(sql.slice(start, t.start.offset), target)[0];
    if (
      child.kind !== "CreateTable" ||
      child.partitionBy ||
      child.partitionOf ||
      child.temporary ||
      child.ifNotExists
    )
      reject();
    const parent =
      name.kind === "word"
        ? name.text.toLowerCase()
        : name.text.slice(1, -1).replaceAll('""', '"');
    parents.set(key(child.name), [parent]);
    base += sql.slice(last, t.start.offset);
    last = tokens[i + 3].end.offset;
  }
  return { base: base + sql.slice(last), parents };
}

export function inheritedTables(
  left: { parents: Map<string, string[]>; base: string; schema: Schema },
  right: { parents: Map<string, string[]>; base: string; schema: Schema },
  target: Target,
  rebuild?: readonly string[][],
) {
  if (!left.parents.size && !right.parents.size) return;
  const selected = new Set(rebuild?.map(key));
  const before = left.schema,
    after = right.schema;
  for (const [child, parent] of left.parents) {
    if (!selected.has(child) || !selected.has(key(parent))) {
      if (
        left.base !== right.base ||
        JSON.stringify(right.parents.get(child)) !== key(parent) ||
        selected.size
      )
        reject();
    }
  }
  for (const [id, parent] of right.parents) {
    const owner = after.getTable(parent),
      child = after.tables.find((t) => key(t.name) === id);
    if (
      !owner ||
      !child ||
      owner.temporary ||
      right.parents.has(key(parent)) ||
      child.columns.some((c) => owner.columns.some((p) => p.name === c.name)) ||
      (before.getTable(child.name) &&
        !selected.has(id) &&
        !left.parents.has(id))
    )
      reject();
  }
  function restore(sql: string) {
    if (!sql) return sql;
    const created = new Set<string>();
    let result = "",
      last = 0;
    for (const statement of parse(sql, target)) {
      if (statement.kind !== "CreateTable") continue;
      const child = key(statement.name),
        parent = right.parents.get(child);
      if (parent) {
        if (
          !created.has(key(parent)) &&
          (selected.has(key(parent)) || !before.getTable(parent))
        )
          reject();
        result +=
          sql.slice(last, statement.end.offset) +
          ' INHERITS ("' +
          parent[0].replaceAll('"', '""') +
          '")';
        last = statement.end.offset;
      }
      created.add(child);
    }
    return result + sql.slice(last);
  }
  return { restore };
}
