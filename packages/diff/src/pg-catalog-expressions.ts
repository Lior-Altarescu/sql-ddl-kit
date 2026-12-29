import type { Column, Constraint, Expression, Schema } from "sql-ddl-kit";

// PostgreSQL deparses coerced literals with casts. Only discard a cast in
// a context that supplies that same scalar type. Keep lengths and collations.
function uncast(tree: Expression, type: string, dimensions = 0) {
  if (tree.kind !== "Cast") return tree;
  const t = tree.dataType;
  return t.builtIn &&
    !t.arguments.length &&
    !t.modifiers.length &&
    t.dimensions.length === dimensions &&
    t.name.toUpperCase().replace(/^CHARACTER VARYING$/, "VARCHAR") === type
    ? tree.operand
    : tree;
}
function literal(tree: Expression, type: string) {
  const value = uncast(tree, type);
  return value.kind === "Literal" && value.text.startsWith("'") ? value : tree;
}

export function pgCatalogExpressions(table: {
  columns: Column[];
  constraints: Constraint[];
}) {
  const strings = new Set<string>();
  for (const column of table.columns) {
    const type = column.dataType;
    if (!type.builtIn || type.dimensions.length) continue;
    if (["TEXT", "VARCHAR"].includes(type.name)) strings.add(column.name);
    if (["TEXT", "VARCHAR", "JSONB", "JSON"].includes(type.name)) {
      for (const c of column.constraints)
        if (c.kind === "Default") c.tree = literal(c.tree, type.name);
    }
  }
  for (const c of table.constraints) {
    if (c.kind === "Check") c.tree = predicate(c.tree, strings);
  }
}

function predicate(tree: Expression, strings: Set<string>): Expression {
  if (tree.kind !== "Binary") return tree;
  if (tree.operator === "AND" || tree.operator === "OR")
    return {
      ...tree,
      left: predicate(tree.left, strings),
      right: predicate(tree.right, strings),
    };
  // For scalar text columns IN ('a','b') is stored as = ANY (ARRAY[...]).
  // VARCHAR can also have both a text coercion and a text[] array cast.

  const left = uncast(tree.left, "TEXT");
  if (
    left.kind !== "Reference" ||
    left.name.length !== 1 ||
    !strings.has(left.name[0])
  )
    return tree;
  if (
    !tree.quantifier &&
    ["=", "<>", "<", ">", "<=", ">="].includes(tree.operator)
  ) {
    return { ...tree, left, right: literal(tree.right, "TEXT") };
  } else if (tree.quantifier === "ANY" && tree.operator === "=") {
    const array = uncast(tree.right, "TEXT", 1);
    if (array.kind !== "Array" || !array.items.length) return tree;
    const items = array.items.map((item) =>
      literal(item, array === tree.right ? "TEXT" : "VARCHAR"),
    );
    if (
      items.every(
        (item) => item.kind === "Literal" && item.text.startsWith("'"),
      )
    ) {
      const { quantifier, ...binary } = tree;
      return {
        ...binary,
        left,
        operator: "IN",
        right: { kind: "List", items, start: array.start, end: array.end },
      };
    }
  }
  return tree;
}

export function pgIndexExpressions(schema: Schema) {
  const tables = new Map(
    schema.tables.map((table) => [
      JSON.stringify(table.name),
      new Map(
        table.columns
          .filter((c) => c.dataType.builtIn && !c.dataType.dimensions.length)
          .map((c) => [c.name, c.dataType.name]),
      ),
    ]),
  );
  for (const index of schema.indexes) {
    const columns = tables.get(JSON.stringify(index.table))!;
    const strings = new Set(
      [...columns]
        .filter(([, type]) => type === "TEXT" || type === "VARCHAR")
        .map(([name]) => name),
    );
    if (index.where) index.where = predicate(index.where, strings);
    for (const part of index.columns) {
      const e = part.expression;
      if (e?.kind === "Call" && e.name.length === 1) {
        const arg = uncast(e.args[0] ?? e, "TEXT");
        if (
          arg.kind !== "Reference" ||
          arg.name.length !== 1 ||
          !strings.has(arg.name[0])
        )
          continue;
        if (["lower", "upper"].includes(e.name[0]) && e.args.length === 1)
          e.args[0] = arg;
        if (e.name[0] === "coalesce" && columns.get(arg.name[0]) === "TEXT")
          e.args = e.args.map((item) => literal(item, "TEXT"));
      }
      if (
        e?.kind === "Binary" &&
        ["->", "->>"].includes(e.operator) &&
        e.left.kind === "Reference" &&
        e.left.name.length === 1 &&
        ["JSON", "JSONB"].includes(columns.get(e.left.name[0])!)
      )
        e.right = literal(e.right, "TEXT");
    }
  }
}
