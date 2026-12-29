# SQL DDL Kit

[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-854dcb)](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/LICENSE)

**Work with MySQL and PostgreSQL schemas in JavaScript and TypeScript.** Turn SQL into an inspectable model, preview migrations and generate JSON Schema without connecting to a database.

[Getting started](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/getting-started.md) · [Guides](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/README.md) · [API](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/core/API.md) · [Compatibility](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/compatibility.md)

## Four packages, one schema model

| What do you want to do? | Package |
| --- | --- |
| Parse DDL, validate definitions and trace dependencies | [sql-ddl-kit](https://www.npmjs.com/package/sql-ddl-kit) |
| Preview SQL and review migration risks | [sql-ddl-kit-diff](https://www.npmjs.com/package/sql-ddl-kit-diff) |
| Derive JSON Schema from table definitions | [sql-ddl-kit-json-schema](https://www.npmjs.com/package/sql-ddl-kit-json-schema) |
| Build typed tools and plugins | [sql-ddl-kit-types](https://www.npmjs.com/package/sql-ddl-kit-types) |

## Examples

Follow one change to an books table. Each example runs independently.

<details>
<summary><strong>Core</strong> · Which columns exist after the migration?</summary>

```sh
npm install sql-ddl-kit
```

```js
import { buildSchema } from "sql-ddl-kit";

const db = buildSchema(`
  CREATE TABLE books (id INT PRIMARY KEY);
  ALTER TABLE books ADD COLUMN status VARCHAR(12) NOT NULL;
`, { dialect: "postgresql", version: "18" });

console.log(db.getTable("books").columns.map(c => c.name).join(", "));
```

```text
id, status
```

[Replay migrations](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/migrations.md) · [Trace dependencies](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/dependency-graph.md)

</details>

<details>
<summary><strong>Diff</strong> · Could this change fail on existing books?</summary>

```sh
npm install sql-ddl-kit-diff
```

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const before = "CREATE TABLE books (id INT PRIMARY KEY);";
const after = "CREATE TABLE books (id INT PRIMARY KEY, status VARCHAR(12) NOT NULL);";
const plan = diffSchemas(before, after, { dialect: "postgresql", version: "18" });
console.log(plan.sql);
console.log(plan.risk.changes[0].reasons[0]);
```

```text
ALTER TABLE "books" ADD COLUMN "status" VARCHAR(12) NOT NULL;
Existing rows may violate the new NOT NULL requirement.
```

For a populated table, add the column as nullable, backfill existing rows and then enforce the constraint. [Review a migration](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/schema-diff.md)

</details>

<details>
<summary><strong>JSON Schema</strong> · What does a valid order status look like?</summary>

```sh
npm install sql-ddl-kit-json-schema
```

```js
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const ddl = "CREATE TABLE books (id INT PRIMARY KEY, status VARCHAR(12) NOT NULL);";
const { schemas } = generateJsonSchema(ddl, { dialect: "mysql", version: "8.4" });
console.log(JSON.stringify(schemas.books.properties.status));
```

```json
{ "type": "string", "maxLength": 12 }
```

[Generate row schemas](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/row-schemas.md)

</details>

<details>
<summary><strong>Types</strong> · How can I check for missing columns in my own tool?</summary>

```sh
npm install sql-ddl-kit
npm install --save-dev sql-ddl-kit-types
```

```ts
import { buildSchema } from "sql-ddl-kit";
import type { Schema } from "sql-ddl-kit-types";

function missing(schema: Schema, table: string, expected: string[]) {
  const columns = schema.getTable(table)?.columns ?? [];
  return expected.filter(name => !columns.some(c => c.name === name));
}

const db = buildSchema("CREATE TABLE books (id INT PRIMARY KEY);",
  { dialect: "mysql", version: "8.4" });
console.log(missing(db, "books", ["id", "status"]).join(", "));
```

```text
status
```

[Build a typed plugin](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/types/README.md)

</details>

**Node.js** 22+ · [**MySQL**](docs/mysql.md) 8.4, 9.7, 26.7, 26.10 · [**PostgreSQL**](docs/postgresql.md) 18, 19

[Benchmarks](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/performance.md) · [Verification](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/core/VERIFICATION.md) · [Contributing](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/CONTRIBUTING.md)
