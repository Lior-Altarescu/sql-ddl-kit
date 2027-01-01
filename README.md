# SQL DDL Kit

[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-854dcb)](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/sql-ddl-kit)](https://www.npmjs.com/package/sql-ddl-kit)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-367c39)](https://nodejs.org/)

**Work with MySQL and PostgreSQL schemas in JavaScript and TypeScript.** Turn SQL into an inspectable model, preview migrations and generate JSON Schema without connecting to a database.

[Online SQL tools](https://lior-altarescu.github.io/sql-ddl-kit/#tools) · [Node.js tutorials](https://lior-altarescu.github.io/sql-ddl-kit/#recipes)

**[Try the playground](https://lior-altarescu.github.io/sql-ddl-kit/)** · [Guides](https://lior-altarescu.github.io/sql-ddl-kit/guides/) · [Inspect a schema](#inspect-a-schema) · [Validate DDL](#validate-ddl) · [Trace dependencies](#trace-dependencies) · [Preview a migration](#preview-a-migration) · [Generate JSON Schema](#generate-json-schema) · [Use TypeScript](#use-typescript)

## Would this change delete stock data?

Suppose the next version of a bookstore schema accidentally omits the `stock` column. The [runnable review](examples/stock-review.test.mjs) compares both definitions offline with MySQL 8.4 as the target.

| Desired schema | Review result |
| --- | --- |
| Keep `id` and `stock` | No migration |
| Keep only `id` | **Critical** · `` ALTER TABLE `books` DROP COLUMN `stock`; `` |

The example checks the generated SQL without executing it. [Run the two tests](CONTRIBUTING.md#first-contribution) or [try a database fork in MyLiteDB](https://lior-altarescu.github.io/mylitedb/tools/forks/).

## Four packages, one schema model

| What do you want to do? | Package | Registry |
| --- | --- | --- |
| Parse DDL, validate definitions and trace dependencies | [sql-ddl-kit](packages/core/README.md) | [npm](https://www.npmjs.com/package/sql-ddl-kit) |
| Preview SQL and review migration risks | [sql-ddl-kit-diff](packages/diff/README.md) | [npm](https://www.npmjs.com/package/sql-ddl-kit-diff) |
| Derive JSON Schema from table definitions | [sql-ddl-kit-json-schema](packages/json-schema/README.md) | [npm](https://www.npmjs.com/package/sql-ddl-kit-json-schema) |
| Build typed tools and plugins | [sql-ddl-kit-types](packages/types/README.md) | [npm](https://www.npmjs.com/package/sql-ddl-kit-types) |

**Node.js** 22+ · [**MySQL**](docs/mysql.md) 8.4, 9.7, 26.7, 26.10 · [**PostgreSQL**](docs/postgresql.md) 18, 19

## Inspect a schema

Save a JavaScript example as `books.mjs` and run `node books.mjs`. Each block runs independently. Start with a table and a migration that adds a book status.

```sh
npm install sql-ddl-kit
```

```js
import { buildSchema } from "sql-ddl-kit";

const db = buildSchema(`
  CREATE TABLE books (id INT PRIMARY KEY);
  ALTER TABLE books ADD COLUMN status VARCHAR(12) NOT NULL;
`, { dialect: "postgresql", version: "18" });

console.log(db.getTable("books").columns.map(c => c.name).join(", ")); // => id, status
```

Use `buildSchema` for the final state. To see the individual statements in execution order, use `parse` instead.

```js
import { parse } from "sql-ddl-kit";

const sql = `
  CREATE TABLE books (id INT PRIMARY KEY);
  ALTER TABLE books ADD COLUMN status VARCHAR(12) NOT NULL;
`;
const statements = parse(sql, { dialect: "mysql", version: "8.4" });
console.log(statements.map(s => s.kind).join(", ")); // => CreateTable, AlterTable
```

### MySQL and PostgreSQL

The same functions accept both targets. Match the SQL and version to your server. Switching the target does not translate SQL.

| | MySQL | PostgreSQL |
| --- | --- | --- |
| Example target | `{ dialect: "mysql", version: "8.4" }` | `{ dialect: "postgresql", version: "18" }` |
| Generated ID | `BIGINT AUTO_INCREMENT PRIMARY KEY` | `BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY` |
| When comparing a dump | Match SQL mode, charset and collation | Match search path, schemas and extensions |

## Validate DDL

A constraint refers to `price`, but the table only declares `id`. Check diagnostics before building a migration. Invalid syntax can also throw a parsing error.

```js
import { validateSchema } from "sql-ddl-kit";

const report = validateSchema(
  "CREATE TABLE books (id INT PRIMARY KEY, CHECK (price >= 0));",
  { dialect: "mysql", version: "8.4" }
);
console.log(report.diagnostics.map(d => d.code).join(", ")); // => UNKNOWN_COLUMN
```

## Trace dependencies

Before removing `status`, find out which indexes depend on it.

```js
import { buildSchema } from "sql-ddl-kit";

const schema = buildSchema(`
  CREATE TABLE books (
    id INT PRIMARY KEY,
    status VARCHAR(12),
    INDEX idx_status (status)
  );
`, { dialect: "mysql", version: "8.4" });

const graph = schema.dependencyGraph;
const status = graph.column("books", "status");
console.log(graph.dependentsOf(status.id).map(node => node.name).join(", ")); // => idx_status
```

## Preview a migration

Compare the current and desired definitions. The planner returns SQL and flags risks before you run anything.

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

### Can two columns share one MySQL ALTER TABLE?

Yes. On MySQL 8.4, 9.7, 26.7 and 26.10, the diff planner groups adjacent plain column additions on the same table by default. Pass `{ combineCompatibleAlters: false }` as the fourth argument to `diffSchemas` for separate statements. [See grouping rules](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/schema-diff.md)

### Will MySQL keep generating the same migration?

MySQL can show a Boolean default as a quoted number. Compare the stored definition against the original DDL to check whether another migration is needed.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const stored = "CREATE TABLE books (id INT PRIMARY KEY, illustrated TINYINT(1) NOT NULL DEFAULT '0');";
const desired = "CREATE TABLE books (id INT PRIMARY KEY, illustrated BOOLEAN NOT NULL DEFAULT FALSE);";
const plan = diffSchemas(stored, desired, { dialect: "mysql", version: "8.4" });
console.log(plan.identical ? "No changes" : plan.sql); // => No changes
```

## Generate JSON Schema

Derive the validation rules for a book's status from its SQL type.

```sh
npm install sql-ddl-kit-json-schema
```

```js
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const ddl = "CREATE TABLE books (id INT PRIMARY KEY, status VARCHAR(12) NOT NULL);";
const { schemas } = generateJsonSchema(ddl, { dialect: "mysql", version: "8.4" });
console.log(JSON.stringify(schemas.books.properties.status)); // => { "type": "string", "maxLength": 12 }
```

[Generate row schemas](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/row-schemas.md)

## Use TypeScript

Core re-exports the shared types. Import them directly from `sql-ddl-kit-types` when writing a tool that accepts a schema from its caller.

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
console.log(missing(db, "books", ["id", "status"]).join(", ")); // => status
```

[Build a typed plugin](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/types/README.md)

## Further reading

[Guides](docs/README.md) · [API](packages/core/API.md) · [Compatibility](docs/compatibility.md) · [Migration replay](docs/migrations.md) · [Dependency graph](docs/dependency-graph.md)

SQL DDL Kit works with schema definitions. Verify migration plans against your server and data before applying them. For untrusted input, set `maxInputLength` and `maxTokens` and follow the [security guidance](SECURITY.md).

To find these examples again, [star SQL DDL Kit on GitHub](https://github.com/Lior-Altarescu/sql-ddl-kit).

[Benchmarks](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/performance.md) · [Verification](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/core/VERIFICATION.md) · [Contributing](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/CONTRIBUTING.md)
