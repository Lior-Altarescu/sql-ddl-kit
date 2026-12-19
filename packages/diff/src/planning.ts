import {
  generate,
  type AlterAction,
  type AlterTable,
  type Constraint,
  type Schema,
  type Target,
} from "sql-ddl-kit";
import type { Change } from "./index.js";

type ForeignKey = Extract<Constraint, { kind: "ForeignKey" }>;
const key = (a: string[]) => JSON.stringify(a);
export function foreignId(owner: string[], fk: ForeignKey) {
  return JSON.stringify([owner, fk.name, fk.columns, fk.table, fk.references]);
}

// Kosaraju's algorithm, using explicit stacks so long FK chains cannot
// overflow the JavaScript call stack. Edges point from child to parent.
function components(graph: Map<string, string[]>) {
  const reverse = new Map([...graph.keys()].map((id) => [id, [] as string[]]));
  for (const [from, tos] of graph)
    for (const to of tos) reverse.get(to)!.push(from);
  const seen = new Set<string>(),
    finished: string[] = [];
  for (const root of graph.keys()) {
    if (seen.has(root)) continue;
    seen.add(root);
    const stack = [{ id: root, i: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1],
        neighbors = graph.get(top.id)!;
      if (top.i === neighbors.length) {
        finished.push(top.id);
        stack.pop();
      } else {
        const next = neighbors[top.i++];
        if (!seen.has(next)) {
          seen.add(next);
          stack.push({ id: next, i: 0 });
        }
      }
    }
  }
  const group = new Map<string, string>();
  for (const root of finished.reverse()) {
    if (group.has(root)) continue;
    group.set(root, root);
    const stack = [root];
    while (stack.length) {
      for (const next of reverse.get(stack.pop()!)!) {
        if (group.has(next)) continue;
        group.set(next, root);
        stack.push(next);
      }
    }
  }
  return group;
}

/** Only split table-level dependency cycles. Existing tables keep their
 * ordinary ALTER operations and never have constraints silently suspended. */
export function deferredForeignKeys(
  schema: Schema,
  changes: Change[],
  reverse: boolean,
) {
  const graph = new Map<string, string[]>();
  for (const c of changes)
    if (c.object === "table" && c.kind === (reverse ? "drop" : "add"))
      graph.set(key(c.table), []);
  const edges = schema.relationships.filter(
    (fk) => graph.has(key(fk.from)) && graph.has(key(fk.table)),
  );
  for (const fk of edges) graph.get(key(fk.from))!.push(key(fk.table));
  const group = components(graph);
  const ids = new Set<string>();
  for (const fk of edges) {
    const from = key(fk.from),
      to = key(fk.table);
    // Never guess a server-assigned constraint name. If the remaining
    // unnamed edges still form a cycle, the ordinary sorter rejects it.
    if (reverse && !fk.name) continue;
    if (from === to) {
      // A self reference to a separately declared unique index must wait
      // for that index. A table-local PK or UNIQUE needs no extra DDL.
      if (
        reverse ||
        !schema.indexes.some(
          (i) =>
            !i.inline &&
            i.unique &&
            key(i.table) === to &&
            i.columns.length === fk.references.length &&
            i.columns.every(
              (c) => c.name !== null && fk.references.includes(c.name),
            ),
        )
      )
        continue;
    } else if (group.get(from) !== group.get(to)) continue;
    ids.add(foreignId(fk.from, fk));
  }
  return ids;
}

export function splitDeferredKeys(
  before: Schema,
  after: Schema,
  changes: Change[],
  target: Target,
) {
  const remove = deferredForeignKeys(before, changes, true),
    add = deferredForeignKeys(after, changes, false);
  const prefix: AlterTable[] = [],
    suffix: AlterTable[] = [];
  function statement(name: string[], action: AlterAction): AlterTable {
    return {
      kind: "AlterTable",
      start: action.start,
      end: action.end,
      name,
      ifExists: false,
      actions: [action],
    };
  }
  for (const fk of before.relationships) {
    if (!remove.has(foreignId(fk.from, fk))) continue;
    const { start, end } = fk;
    prefix.push(
      statement(
        fk.from,
        target.dialect === "mysql"
          ? { kind: "DropKey", key: "FOREIGN KEY", name: fk.name!, start, end }
          : {
              kind: "DropConstraint",
              ifExists: false,
              behavior: null,
              name: fk.name!,
              start,
              end,
            },
      ),
    );
  }
  const tables = after.tables.map((t) => {
    if (!add.size) return t;
    const keep = (c: Constraint) => {
      if (c.kind !== "ForeignKey" || !add.has(foreignId(t.name, c)))
        return true;
      suffix.push(
        statement(t.name, {
          kind: "AddConstraint",
          constraint: c,
          start: c.start,
          end: c.end,
        }),
      );
      return false;
    };
    const count = suffix.length;
    const constraints = t.constraints.filter(keep);
    const columns = t.columns.map((col) => ({
      ...col,
      constraints: col.constraints.filter(keep),
    }));
    return count === suffix.length ? t : { ...t, constraints, columns };
  });
  return {
    tables,
    prefix: generate(prefix, target),
    suffix: generate(suffix, target),
  };
}
