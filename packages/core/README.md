![SQL DDL Kit schema parser](https://raw.githubusercontent.com/Lior-Altarescu/sql-ddl-kit/main/docs/assets/core.svg)

# sql-ddl-kit

[![sql-ddl-kit on npm](https://img.shields.io/npm/v/sql-ddl-kit?label=npm)](https://www.npmjs.com/package/sql-ddl-kit)

Parse MySQL and PostgreSQL table definitions, validate expressions and trace a JSON key to the index that depends on it. Runs offline on Node.js 22+.

## Install

```sh
npm install sql-ddl-kit
```

Requires Node.js 22 or later. The package ships ESM and TypeScript declarations. Save any JavaScript example below as `example.mjs` and run `node example.mjs`.

## Configure a parser once

Use `parse(sql)` to inspect statements. Use `buildSchema(sql)` when you need to inspect the resulting tables after replaying DDL. The standalone diff and JSON Schema packages accept raw SQL directly.

```js
import { DDLKit } from "sql-ddl-kit";

const kit = new DDLKit({ dialect: "postgresql", version: "18" });
const statements = kit.parse("CREATE TABLE users(id INT PRIMARY KEY);");
console.log(statements[0].kind);
```

```text
CreateTable
```

Use `{ dialect: "mysql", version: "8.4" }` for MySQL 8.4 LTS. Pinning the version selects its function catalog and rejects unsupported types such as `VECTOR`.

## Reuse the schema

Pass SQL directly to `kit.parse(sql)` or `kit.validate(sql)`. For a single task, `JSONSchemaGenerator.generate(sql)` and `SchemaDiff.compare(current, desired)` are instance methods in the companion packages. To share work across plugins, call `kit.buildSchema(sql)` once and reuse that model on the same kit instance. The [offline review example](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/examples/review.mjs) validates the desired model, generates a complete row schema and compares it with the current table definition. Check both `valid` and `complete` when interpreting validation results.

## Change a formula

PostgreSQL `ALTER TABLE products ALTER COLUMN total SET EXPRESSION AS (price + coalesce(tax, 0))` produces a `SetExpression` action. Replay the statement with the original definition to refresh the dependency graph. In TypeScript, also handle `Subquery` when switching on expression kinds. See [the upgrade guide](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/migration-0.3.md).

## Parse a table

```js
import { parse } from "sql-ddl-kit";

const [table] = parse(
  "CREATE TABLE posts (id bigint PRIMARY KEY, body jsonb NOT NULL)",
  { dialect: "postgresql", version: "19" }
);

console.log(JSON.stringify({
  table: table.name,
  columns: table.columns.map(c => [c.name, c.dataType.name])
}));
```

```json
{
  "table": ["posts"],
  "columns": [["id", "bigint"], ["body", "jsonb"]]
}
```

The example selects names and types from the AST. A [full MySQL AST example](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/core/examples/editions.ast.json) includes constraints, expression nodes and source positions. A qualified name like `public.posts` has two parts.

<details>
<summary>MySQL 8.4 · Follow a JSON path through a generated hash</summary>

## MySQL · Trace a generated hash

Which index reads `metadata` through a generated column? Start with the source column and follow its dependents.

```js
import { buildSchema } from "sql-ddl-kit";

const schema = buildSchema(`
  CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    metadata JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(metadata ->> '$.path'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`, { dialect: "mysql", version: "8.4" });

const graph = schema.dependencyGraph;
const column = graph.column("editions", "metadata");
if (!column) throw new Error("Missing editions.metadata");

console.log(JSON.stringify(graph.dependentsOf(column.id).map(n => n.name)));
```

```json
["$.path", "LOWER", "SHA2", "edition_code", "idx_edition_code"]
```

Use `dependenciesOf(id)` to walk in the other direction. IDs are local to a graph. See [dependency traversal](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/dependency-graph.md) and [dynamic JSON paths](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/json-paths.md).

</details>

<details>
<summary>PostgreSQL · Replay a migration</summary>

## PostgreSQL · Replay a migration

Supply the starting DDL and subsequent changes in execution order. Replay starts from an empty schema.

```js
import { buildSchema } from "sql-ddl-kit";

const db = buildSchema(`
  CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);
  ALTER TABLE events ADD COLUMN kind text
    GENERATED ALWAYS AS (payload ->> 'kind') STORED;
  CREATE INDEX events_kind_idx ON events (kind);
`, { dialect: "postgresql", version: "19" });

console.log(JSON.stringify({
  columns: db.getTable("events").columns.map(c => c.name),
  indexes: db.indexes.map(i => i.name.join("."))
}));
```

```json
{
  "columns": ["id", "payload", "kind"],
  "indexes": ["events_kind_idx"]
}
```

</details>

## Validate before deployment

```js
import { validateSchema } from "sql-ddl-kit";

const report = validateSchema(
  "CREATE TABLE tasks (id int CHECK (missing > 0))",
  { dialect: "postgresql", version: "19" }
);

console.log(JSON.stringify({
  valid: report.valid,
  issues: report.diagnostics.map(d => d.code)
}));
```

```json
{ "valid": false, "issues": ["UNKNOWN_COLUMN"] }
```

| `report.valid` | What to do |
| --- | --- |
| `true` | No issues found by static checks. Verify the migration on your server. |
| `false` | Fix the reported errors. |
| `null` | Review unresolved warnings or supply missing context. |

Syntax failures throw `SqlSyntaxError` with a position. Schema replay can also throw, for example when altering a missing table. [Read the validation guide](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/validation.md).

<details>
<summary>TypeScript, plugins and public API</summary>

Core 0.3.x re-exports `DatabaseConfig`, `Schema` and the plugin interfaces from [sql-ddl-kit-types](https://www.npmjs.com/package/sql-ddl-kit-types). This dependency contains declarations only. You can import both the runtime class and types from core.

```ts
import { DDLKit, type DatabaseConfig, type Schema } from "sql-ddl-kit";

const config = { dialect: "mysql", version: "8.4" } satisfies DatabaseConfig;
const kit = new DDLKit(config);
const model: Schema = kit.buildSchema("CREATE TABLE docs(id INT PRIMARY KEY);");
console.log(model.tables.length); // 1
```

Register plugins before preparing models. A prepared model belongs to the instance that built it. When upgrading from 0.1.x, recompile exhaustive AST handlers for the new statement and action variants. See [configured instances](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/core/API.md#configured-instances).

## API at a glance

| Task | Exports |
| --- | --- |
| Inspect SQL and source locations | `parse`, `tokenize`, `SqlSyntaxError` |
| Analyze expressions and JSON paths | `parseExpression`, `inferExpression`, `parseJsonPath`, `resolveJsonPath` |
| Replay, check and render DDL | `buildSchema`, `validateSchema`, `generate` |
| Inspect target capabilities | `getFunctions`, `getCollations`, `getExtensionTypes`, `checkDomainValue` |
| Discover PostgreSQL metadata | `discoverPostgresCatalog`, `postgresCatalogSQL`, `postgresTarget` |

</details>

## Supported targets

| Dialect | Tested versions |
| --- | --- |
| `mysql` | `8.4`, `9.7`, `26.7`, `26.10` |
| `postgresql` | `18`, `19` |

Pin the target version for repeatable results. [Local benchmarks](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/core/PERFORMANCE.md) measured median parse times of 343 ms for MySQL and 414 ms for PostgreSQL on 15,000 synthetic DDL statements. Measure your own workload before sizing a service.

<details>
<summary>PostgreSQL · Export extension metadata for offline analysis</summary>

## Export a PostgreSQL catalog for offline use

For pgvector, PostGIS or custom types, capture a manifest using `psql` and the application's connection settings. This optional step reads a live catalog.

```sh
npx --no-install ddl-pg-catalog > postgres.catalog.json
```

Keep the file private. Pass its parsed JSON to `postgresTarget` to use it offline. [Configure PostgreSQL extensions](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/extensions.md).

</details>

## Limits

The parser targets table DDL and supported migrations. It does not execute SQL, translate dialects, parse general queries or generate migrations from a diff. Server settings, privileges, extension code and data can affect execution.

For untrusted SQL set `maxInputLength` and `maxTokens`. Both default to unlimited. Bound standalone JSON paths separately and use process isolation for strict resource limits.

[Compatibility details](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/compatibility.md) · [Security policy](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/SECURITY.md) · [Changelog](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/CHANGELOG.md)
