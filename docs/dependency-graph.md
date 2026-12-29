# Trace dependencies in both directions

A generated column can hide a dependency that an index definition alone cannot show. Build the final schema, locate a source column and follow the links to its consumers.

```js
import { buildSchema } from "sql-ddl-kit";

const { dependencyGraph: graph } = buildSchema(`
  CREATE TABLE editions (
    attributes JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(attributes ->> '$.format'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`, { dialect: "mysql", version: "26.10" });

const source = graph.column("editions", "attributes");
if (!source) throw new Error("Missing column");
const affected = graph.dependentsOf(source.id);
const index = affected.find(node => node.kind === "Index");
if (!index) throw new Error("Missing index");

console.log(JSON.stringify({
  downstream: affected.map(node => node.name),
  upstream: graph.dependenciesOf(index.id).map(node => node.name)
}));
```

```json
{
  "downstream": ["$.format", "LOWER", "SHA2", "edition_code", "idx_edition_code"],
  "upstream": ["edition_code", "SHA2", "LOWER", "$.format", "attributes"]
}
```

## Reading the result

Edges run from an input to its consumer. Both helpers traverse transitively in breadth-first order, returning each reachable node once. A branched result is a set of affected nodes in traversal order. Adjacent entries need not connect directly. Inspect `graph.edges` for direct links.

- Use `graph.column(["sales", "editions"], "attributes")` for a qualified name.
- Keep IDs local to a single build. Two calls with the same name can be different nodes.
- JSON serialization retains nodes and edges. Rebuild the schema to recover lookup methods.
- A dynamic path can depend on both a document and the expression that builds its path. The actual key can vary by row.

The graph covers generated expressions, checks, defaults, indexes, keys and supported views. Verify external dependencies and server cascade rules before deleting an object.

[All guides](README.md) · [MySQL graph](../packages/core/examples/editions.dependencies.json) · [PostgreSQL graph](../packages/core/examples/editions.postgresql.dependencies.json)
