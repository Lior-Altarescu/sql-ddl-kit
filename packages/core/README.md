![SQL DDL Kit schema parser](https://lior-altarescu.github.io/sql-ddl-kit/guides/assets/core.svg)

# sql-ddl-kit

[![sql-ddl-kit on npm](https://img.shields.io/npm/v/sql-ddl-kit?label=npm)](https://www.npmjs.com/package/sql-ddl-kit)

[Playground](https://lior-altarescu.github.io/sql-ddl-kit/#playground) · [Guides](https://lior-altarescu.github.io/sql-ddl-kit/guides/) · [API reference](https://lior-altarescu.github.io/sql-ddl-kit/guides/api.html)

Find the columns, expressions and indexes affected by a schema change. SQL DDL Kit parses MySQL and PostgreSQL DDL and builds a schema in memory. You can inspect a migration before connecting to a database.

```sh
npm install sql-ddl-kit
```

Use Node.js 22+ and ESM. Save any example below as `example.mjs` and run `node example.mjs`.

## What breaks if a JSON key moves?

A bookstore stores the edition format in JSON. A generated column hashes the lowercase format for lookups. The index only names the hash column, so searching index definitions for `attributes` would miss it.

```js
import { buildSchema } from "sql-ddl-kit";

const schema = buildSchema(`
  CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    attributes JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(attributes ->> '$.format'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`, { dialect: "mysql", version: "8.4" });

const graph = schema.dependencyGraph;
const column = graph.column("editions", "attributes");
if (!column) throw new Error("Missing editions.attributes");

console.log(JSON.stringify(graph.dependentsOf(column.id).map(n => n.name))); // => ["$.format", "LOWER", "SHA2", "edition_code", "idx_edition_code"]
```

Use `dependenciesOf(id)` to walk in the other direction. IDs are local to a graph. See [dependency traversal](https://lior-altarescu.github.io/sql-ddl-kit/guides/dependency-graph.html) and [dynamic JSON paths](https://lior-altarescu.github.io/sql-ddl-kit/guides/json-paths.html).

This example has one dependency chain. For branching graphs, inspect `graph.edges` to see which nodes connect directly.

## PostgreSQL · Replay a migration

Supply the starting DDL and subsequent changes in execution order. Replay starts from an empty schema.

```js
import { buildSchema } from "sql-ddl-kit";

const db = buildSchema(`
  CREATE TABLE editions (id bigint PRIMARY KEY, payload jsonb NOT NULL);
  ALTER TABLE editions ADD COLUMN kind text
    GENERATED ALWAYS AS (payload ->> 'kind') STORED;
  CREATE INDEX editions_kind_idx ON editions (kind);
`, { dialect: "postgresql", version: "19" });

console.log(JSON.stringify({
  columns: db.getTable("editions").columns.map(c => c.name),
  indexes: db.indexes.map(i => i.name.join("."))
}));
```

```json
{
  "columns": ["id", "payload", "kind"],
  "indexes": ["editions_kind_idx"]
}
```

## Catch a CHECK constraint that references a missing column

```js
import { validateSchema } from "sql-ddl-kit";

const report = validateSchema(
  "CREATE TABLE books (id int CHECK (missing > 0))",
  { dialect: "postgresql", version: "19" }
);

console.log(JSON.stringify({
  valid: report.valid,
  issues: report.diagnostics.map(d => d.code)
})); // => { "valid": false, "issues": ["UNKNOWN_COLUMN"] }
```

| `report.valid` | What to do |
| --- | --- |
| `true` | No issues found by static checks. Verify the migration on your server. |
| `false` | Fix the reported errors. |
| `null` | Review unresolved warnings or supply missing context. |

Syntax failures throw `SqlSyntaxError` with a position. Schema replay can also throw, for example when altering a missing table. [Read the validation guide](https://lior-altarescu.github.io/sql-ddl-kit/guides/validation.html).

Check `report.complete` alongside `report.valid` when your deployment requires all expressions to resolve.

## Work with the result

| Task | Entry point |
| --- | --- |
| Locate a statement in the original SQL | [Parse and regenerate DDL](https://lior-altarescu.github.io/sql-ddl-kit/guides/parsing.html) |
| Inspect tables, keys and relationships | [Build a schema](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-builder.html) |
| Configure pgvector or custom types | [Discover PostgreSQL extensions](https://lior-altarescu.github.io/sql-ddl-kit/guides/extensions.html) |
| Share one configured model across plugins | [Review a migration](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/examples/review.mjs) |

Use [Diff](https://www.npmjs.com/package/sql-ddl-kit-diff) for migration previews, [JSON Schema](https://www.npmjs.com/package/sql-ddl-kit-json-schema) for row contracts and [Types](https://www.npmjs.com/package/sql-ddl-kit-types) for plugin interfaces. Core also exports the shared types.

## Supported targets

| Dialect | Tested versions |
| --- | --- |
| `mysql` | `8.4`, `9.7`, `26.7`, `26.10` |
| `postgresql` | `18`, `19` |

Pin the server version to select the correct type and function catalog. [Benchmarks](https://lior-altarescu.github.io/sql-ddl-kit/guides/benchmarks.html)

## Limits

The parser targets table DDL and supported migrations. It does not execute SQL, translate dialects, parse general queries or generate migrations from a diff. Server settings, privileges, extension code and data can affect execution.

For untrusted SQL set `maxInputLength` and `maxTokens`. SQL defaults to 16,777,216 UTF-16 code units and 1,000,000 tokens. Standalone JSON paths default to 1,048,576 code units and 524,288 tokens. Raise the limits explicitly for larger trusted inputs. Use process isolation for strict resource limits.

[Compatibility details](https://lior-altarescu.github.io/sql-ddl-kit/guides/compatibility.html) · [Security policy](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/SECURITY.md) · [Changelog](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/CHANGELOG.md)

[Upgrade to 1.0 and review compatibility](https://lior-altarescu.github.io/sql-ddl-kit/guides/migration-1.html)
