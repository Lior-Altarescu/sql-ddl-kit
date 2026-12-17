# Inspect the final schema

`buildSchema` starts from an empty catalog and applies statements in order. The result exposes tables, indexes, foreign keys and a dependency graph. Use `getTable("books")` for an unqualified name or `getTable(["sales", "books"])` for a schema-qualified lookup. Handle `undefined` for missing tables.

## Distinguish declared and inferred indexes

In this MySQL example, `by_total` is declared in the table. The foreign key on `author_id` also needs an index. The model reports that inferred index separately.

```js
import { buildSchema } from "sql-ddl-kit";

const schema = buildSchema(`
  CREATE TABLE authors (id int PRIMARY KEY);
  CREATE TABLE books (
    id int PRIMARY KEY,
    author_id int,
    total decimal(10,2),
    INDEX by_total (total),
    FOREIGN KEY (author_id) REFERENCES authors(id)
  );
`, { dialect: "mysql", version: "26.10" });

const fk = schema.relationships[0];
console.log(JSON.stringify({
  relation: [fk.from, fk.columns, fk.table, fk.references],
  inline: schema.indexes.filter(i => i.inline).map(i => i.name),
  inferred: schema.implicitIndexes.map(i => i.columns)
}));
```

```json
{
  "relation": [["books"], ["author_id"], ["authors"], ["id"]],
  "inline": [["by_total"]],
  "inferred": [["author_id"]]
}
```

MySQL inline indexes also remain in the table constraints. If you emit standalone indexes after table definitions, skip entries with `inline: true` to avoid duplicates. Check the server catalog for actual implicit index names and storage behavior.

For PostgreSQL expression indexes, inspect `part.expression` when a key part's `name` is `null`. Qualified identifiers use arrays so the schema and object can be read separately.

[All guides](README.md) · [Trace dependencies](dependency-graph.md) · [Replay migrations](migrations.md)
