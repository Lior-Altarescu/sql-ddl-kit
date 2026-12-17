# Inspect your first table

Install the package in a Node.js 22+ project. It ships as ESM with TypeScript declarations and has no runtime dependencies.

```sh
npm install sql-ddl-kit
```

Save this example as `books.mjs` and run `node books.mjs`. It reads the column names without connecting to a database.

```js
import { buildSchema } from "sql-ddl-kit";

const target = { dialect: "postgresql", version: "19" };
const sql = `
  CREATE TABLE books (
    id bigint PRIMARY KEY,
    total numeric(12,2) CHECK (total >= 0)
  );
`;
const schema = buildSchema(sql, target);
const books = schema.getTable("books");
if (!books) throw new Error("Missing books table");
console.log(JSON.stringify(books.columns.map(column => column.name)));
```

```json
["id", "total"]
```

## Choose an input and a result

Supply DDL text and the same target to each operation. Pin the version for reproducibility. In TypeScript, declare the target with `as const` or `satisfies Target` to preserve the dialect and version literals.

- Use [`parse`](parsing.md) to inspect each statement in order, including changes later undone.
- Use [`buildSchema`](schema-builder.md) to inspect the final state. Include the initial table definitions before any migrations.
- Use [`validateSchema`](validation.md) to check the final state against version-specific rules. Handle exceptions as well as diagnostics.

For MySQL, use a target such as `{ dialect: "mysql", version: "26.10" }` and supply MySQL DDL. Changing the target does not translate SQL between engines.

[All guides](README.md) · [Supported versions](compatibility.md)
