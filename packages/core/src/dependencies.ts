import { clauseChildren } from "./parser/window.js";
import type { DependencyNode } from "sql-ddl-kit-types";
export type { DependencyNode } from "sql-ddl-kit-types";
import type { CreateTable, CreateIndex, CreateView } from "./ast.js";
import type { Expression } from "./parser/expression.js";

export function children(e: Expression): Expression[] {
  switch (e.kind) {
    // Local table columns inside a SELECT never belong to the enclosing
    // table. Without a FROM clause, expressions can reference its columns.
    case "Subquery":
      return e.select.from || e.setOperations.length
        ? []
        : e.select.items.map((item) => item.expression);
    case "Call":
      return e.aggregate ? [...e.args, ...clauseChildren(e.aggregate)] : e.args;
    case "Binary":
      return e.escape ? [e.left, e.right, e.escape] : [e.left, e.right];
    case "Subscript":
      return [e.operand, e.index];
    case "Group":
    case "Array":
    case "List":
      return e.items;
    case "Unary":
    case "Collate":
    case "Cast":
      return [e.operand];
    case "Case":
      return [
        ...(e.subject ? [e.subject] : []),
        ...e.branches.flatMap((b) => [b.when, b.then]),
        ...(e.otherwise ? [e.otherwise] : []),
      ];
    default:
      return [];
  }
}

export function buildDependencies(
  tables: CreateTable[],
  indexes: CreateIndex[],
  implicit: { table: string[]; name: string; columns: string[] }[],
  views: Iterable<CreateView>,
  mysql: boolean,
) {
  const nodes: DependencyNode[] = [],
    edges: { from: number; to: number }[] = [];
  const forward = new Map<number, Set<number>>(),
    back = new Map<number, Set<number>>();
  const columns = new Map<string, number>();
  const key = (table: string[], name: string) =>
    JSON.stringify([...table, mysql ? name.toLowerCase() : name]);
  const lookup = (table: string[], name: string) =>
    columns.get(key(table, name));
  function connect(from: number | undefined, to: number) {
    if (from === undefined || forward.get(from)?.has(to)) return;
    edges.push({ from, to });
    if (!forward.has(from)) forward.set(from, new Set());
    if (!back.has(to)) back.set(to, new Set());
    forward.get(from)!.add(to);
    back.get(to)!.add(from);
  }
  function node(
    table: string[],
    name: string,
    kind: Exclude<DependencyNode["kind"], "JsonPath" | "DynamicJsonPath">,
  ) {
    const id = nodes.length;
    nodes.push({ id, table, name, kind });
    return id;
  }
  const byName = new Map(tables.map((t) => [JSON.stringify(t.name), t]));
  for (const t of tables)
    for (const c of t.columns)
      columns.set(key(t.name, c.name), node(t.name, c.name, "Column"));
  function trace(table: string[], e: Expression, to: number | number[]) {
    const targets = typeof to === "number" ? [to] : to;
    const feed = (id: number | undefined) => {
      for (const dest of targets) connect(id, dest);
    };
    if (e.kind === "Reference") {
      feed(lookup(table, e.name.at(-1)!));
      return;
    }
    let consumers = targets;
    if (e.kind === "Call") {
      const id = node(table, e.name.join("."), "Call");
      feed(id);
      consumers = [id];
    }
    const inputs = children(e);
    const paths: number[] = [];
    const used = new Set<number>();
    for (const path of e.jsonPaths ?? []) {
      const id = nodes.length;
      nodes.push({ id, table, name: path.raw, kind: "JsonPath", path });
      paths.push(id);
    }
    for (const path of e.dynamicPaths ?? []) {
      const id = nodes.length;
      nodes.push({
        id,
        table,
        name: "dynamic " + path.format,
        kind: "DynamicJsonPath",
        path,
      });
      paths.push(id);
      for (let i = path.argument; i < path.argument + (path.count ?? 1); i++) {
        used.add(i);
        trace(table, inputs[i], id);
      }
    }
    if (paths.length) {
      for (const id of paths) for (const dest of consumers) connect(id, dest);
      trace(table, inputs[0], paths);
      used.add(0);
    }
    inputs.forEach((arg, i) => {
      if (!used.has(i)) trace(table, arg, consumers);
    });
  }
  for (const t of tables) {
    if (t.partitionOf)
      for (const col of t.columns)
        connect(
          lookup(t.partitionOf.parent, col.name),
          lookup(t.name, col.name)!,
        );
    if (t.partitionBy) {
      const id = node(t.name, t.partitionBy.strategy, "PartitionKey");
      for (const expr of [
        ...t.partitionBy.keys,
        ...(t.partitionBy.subpartition?.keys ?? []),
      ])
        trace(t.name, expr, id);
    }
    for (const col of t.columns)
      for (const c of col.constraints) {
        if ("tree" in c && c.kind !== "Check")
          trace(t.name, c.tree, lookup(t.name, col.name)!);
      }
    for (const c of [
      ...t.constraints,
      ...t.columns.flatMap((col) => col.constraints),
    ]) {
      if (c.kind === "Check")
        trace(t.name, c.tree, node(t.name, c.name ?? "CHECK", "Check"));
      else if (
        c.kind === "PrimaryKey" ||
        c.kind === "Unique" ||
        c.kind === "ForeignKey"
      ) {
        const id = node(t.name, c.name ?? c.kind, c.kind);
        for (const col of c.columns) connect(lookup(t.name, col), id);
        if (c.kind === "ForeignKey") {
          const parent = byName.get(JSON.stringify(c.table));
          const primary =
            parent &&
            [
              ...parent.constraints,
              ...parent.columns.flatMap((x) => x.constraints),
            ].find((k) => k.kind === "PrimaryKey");
          for (const col of c.references.length
            ? c.references
            : primary?.kind === "PrimaryKey"
              ? primary.columns
              : [])
            connect(lookup(c.table, col), id);
        }
      }
    }
  }
  for (const i of indexes) {
    const id = node(i.table, i.name.join("."), "Index");
    for (const part of i.columns)
      if (part.name === null) trace(i.table, part.expression, id);
      else connect(lookup(i.table, part.name), id);
    for (const name of i.include ?? []) connect(lookup(i.table, name), id);
    if (i.where) trace(i.table, i.where, id);
  }
  for (const i of implicit) {
    const id = node(i.table, i.name, "Index");
    for (const col of i.columns) connect(lookup(i.table, col), id);
  }
  const viewIds = new Map<string, number>();
  for (const v of views) {
    const id = node(v.from, v.name.join("."), "View");
    viewIds.set(JSON.stringify(v.name), id);
    connect(viewIds.get(JSON.stringify(v.from)), id);
    if (v.columns.length)
      for (const col of v.columns) connect(lookup(v.from, col.at(-1)!), id);
    else
      for (const col of byName.get(JSON.stringify(v.from))?.columns ?? [])
        connect(lookup(v.from, col.name), id);
    if (v.where) trace(v.from, v.where, id);
  }
  function walk(id: number, links: Map<number, Set<number>>) {
    const seen = new Set([id]),
      result: DependencyNode[] = [];
    for (const current of seen)
      for (const next of links.get(current) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          result.push(nodes[next]);
        }
    return result;
  }
  return {
    nodes,
    edges,
    column(table: string | string[], name: string) {
      const id = lookup(typeof table === "string" ? [table] : table, name);
      return id === undefined ? undefined : nodes[id];
    },
    dependentsOf: (id: number) => walk(id, forward),
    dependenciesOf: (id: number) => walk(id, back),
  };
}
