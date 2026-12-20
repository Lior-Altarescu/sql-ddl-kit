import type { Schema, Column, CreateTable } from "sql-ddl-kit-types";
import { buildDependencies } from "./dependencies.js";

// PostgreSQL copies column definitions, default expressions, NOT NULL and
// inheritable checks. Indexes, identities and foreign keys stay on the parent.
function inheritedColumn(column: Column, primary: Set<string>): Column {
  const constraints = column.constraints.filter(
    (c) =>
      c.kind === "NotNull" ||
      c.kind === "Default" ||
      c.kind === "Generated" ||
      (c.kind === "Check" && !c.noInherit),
  );
  if (
    (primary.has(column.name) ||
      column.constraints.some(
        (c) => c.kind === "Identity" || c.kind === "PrimaryKey",
      )) &&
    !constraints.some((c) => c.kind === "NotNull")
  ) {
    constraints.push({ kind: "NotNull", start: column.start, end: column.end });
  }
  return { ...column, constraints };
}

// Adapters retain a separate local definition for rendering INHERITS.
// Only the public row projection gets the parent's columns and check edges.
export function expandInheritance(model: Schema) {
  const edges = model.objects?.filter((o) => o.object === "inheritance");
  if (!edges?.length) return;
  const lookup = model.getTable;
  const expanded = new Map<CreateTable, CreateTable>();
  const children = new Set(edges.map((edge) => lookup(edge.table)));
  for (const edge of edges) {
    const parent = lookup(edge.name),
      child = lookup(edge.table);
    if (
      !parent ||
      !child ||
      parent.temporary ||
      children.has(parent) ||
      expanded.has(child) ||
      parent.columns.some((c) =>
        child.columns.some((local) => local.name === c.name),
      )
    )
      throw Error(
        "Expected a single PostgreSQL parent with distinct inherited columns",
      );
    const primary = new Set(
      parent.constraints.flatMap((c) =>
        c.kind === "PrimaryKey" ? c.columns : [],
      ),
    );
    const inherited = parent.columns.map((c) => inheritedColumn(c, primary));
    const checks = parent.constraints.filter(
      (c) => c.kind === "Check" && !c.noInherit,
    );
    expanded.set(child, {
      ...child,
      columns: [...inherited, ...child.columns],
      constraints: [...checks, ...child.constraints],
    });
  }
  model.tables = model.tables.map((t) => expanded.get(t) ?? t);
  model.getTable = (name) => {
    const table = lookup(name);
    return table && (expanded.get(table) ?? table);
  };
  model.dependencyGraph = buildDependencies(
    model.tables,
    model.indexes,
    model.implicitIndexes,
    model.views,
    false,
  );
}
