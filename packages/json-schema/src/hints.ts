import type { Schema } from "sql-ddl-kit";
type Shape = {
  anyOf?: [
    { type: "object"; properties: Record<string, Shape> },
    { not: { type: "object" } },
  ];
};

// Follow only contiguous accesses from a column. Array indexes, filters and
// function results don't establish a property on the original JSON object.
export function inferPaths(db: Schema) {
  const { nodes, edges } = db.dependencyGraph;
  const shapes = new Map<number, Shape>();
  const truncated = new Set<number>();
  const next = new Map<number, number[]>();
  for (const { from, to } of edges) {
    if (nodes[to].kind !== "JsonPath") continue;
    const children = next.get(from) ?? [];
    children.push(to);
    next.set(from, children);
  }
  for (const [source, paths] of next) {
    if (nodes[source].kind !== "Column") continue;
    const root: Shape = {};
    const queue = paths.map((id) => ({ id, shape: root, depth: 0 }));
    let count = 0;
    for (const item of queue) {
      const node = nodes[item.id] as Extract<
        (typeof nodes)[number],
        { kind: "JsonPath" }
      >;
      let { shape, depth } = item;
      for (const segment of node.path.segments.slice(1)) {
        if (segment.kind !== "Property") break;
        if (
          depth >= 32 ||
          (count >= 256 &&
            !Object.hasOwn(shape.anyOf?.[0].properties ?? {}, segment.name))
        ) {
          truncated.add(source);
          break;
        }
        depth++;
        // Both branches together accept every JSON value. Explicit object types
        // keep strict validators happy without asserting that the value is an object.
        shape.anyOf ??= [
          { type: "object", properties: Object.create(null) },
          { not: { type: "object" } },
        ];
        const properties: Record<string, Shape> = shape.anyOf[0].properties;
        if (!Object.hasOwn(properties, segment.name)) count++;
        shape = properties[segment.name] ??= {};
      }
      if (depth - item.depth === node.path.segments.length - 1)
        for (const id of next.get(item.id) ?? [])
          queue.push({ id, shape, depth });
    }
    if (root.anyOf) shapes.set(source, root);
  }
  return { shapes, truncated };
}
