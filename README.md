![SQL DDL Kit — MySQL, PostgreSQL and TypeScript](docs/assets/banner.svg)

[![npm version](https://img.shields.io/npm/v/sql-ddl-kit?color=087e70)](https://www.npmjs.com/package/sql-ddl-kit)
[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/sql-ddl-kit)](packages/core/package.json)
[![Package size](https://img.shields.io/npm/unpacked-size/sql-ddl-kit)](packages/core/PERFORMANCE.md)
[![Runtime dependencies](https://img.shields.io/badge/runtime_deps-0-087e70)](packages/core/package.json)
[![MIT license](https://img.shields.io/npm/l/sql-ddl-kit)](LICENSE)

# SQL DDL Kit

**Which index depends on a JSON key?** SQL DDL Kit parses MySQL and PostgreSQL table definitions, replays migrations in memory and traces dependencies through generated expressions. It runs offline with zero runtime dependencies.

[Quick start](#quick-start) · [JSON Schema](#json-schema-generator) · [Guides](docs/README.md) · [API](packages/core/API.md) · [Compatibility](docs/compatibility.md) · [Comparison](docs/comparison.md) · [Benchmarks](#performance)

## Choose a package

| Task | Install |
|---|---|
| Parse DDL, replay migrations or trace dependencies | [sql-ddl-kit](https://www.npmjs.com/package/sql-ddl-kit) |
| Generate JSON Schema for database rows, inserts or updates | [sql-ddl-kit-json-schema](https://www.npmjs.com/package/sql-ddl-kit-json-schema) |

The generator includes the parser as a dependency. If you already use `buildSchema`, pass the model to `fromSchema` to avoid parsing twice. See the [validation example](packages/json-schema/README.md#validate-an-insert-with-ajv) for a complete request check.

## Quick start

Install in a Node.js 22+ project. The package ships ESM and TypeScript declarations.

```sh
npm install sql-ddl-kit
```

### Trace a JSON key to its index

A migration will rename the JSON key `path` to `uri`. The index definition only mentions `edition_code`. Which expression needs to change so the index still holds the intended hash?

Save this as `trace.mjs` and run `node trace.mjs`.

```js
import { buildSchema } from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" };
const schema = buildSchema(`
  CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    metadata JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(metadata ->> '$.path'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`, mysql);

const graph = schema.dependencyGraph;
const source = graph.column("editions", "metadata");
if (!source) throw new Error("Missing editions.metadata");

const impact = graph.dependentsOf(source.id).map(({ kind, name }) => ({ kind, name }));
console.log(JSON.stringify(impact));
```

```json
[
  { "kind": "JsonPath", "name": "$.path" },
  { "kind": "Call", "name": "LOWER" },
  { "kind": "Call", "name": "SHA2" },
  { "kind": "Column", "name": "edition_code" },
  { "kind": "Index", "name": "idx_edition_code" }
]
```

```mermaid
flowchart LR
  source["metadata"] --> path["$.path"] --> lower["LOWER"] --> hash["SHA2"] --> col["edition_code"] --> idx["idx_edition_code"]
```

Update the extraction inside `edition_code` and verify the indexed values after backfilling the JSON editions. The graph identifies structural dependencies. It cannot tell you which rows have a missing key.

[Inspect the full AST](packages/core/examples/editions.ast.json) · [See the graph data](packages/core/examples/editions.dependencies.json) · [Trace dependencies in both directions](docs/dependency-graph.md)

## What survives a PostgreSQL migration?

Replay the starting schema and changes together. The AST preserves the steps. The resulting schema shows the final names and indexes.

```js
import { buildSchema, parse } from "sql-ddl-kit";

const pg = { dialect: "postgresql", version: "19" };
const sql = `
  CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);
  ALTER TABLE events ADD COLUMN kind text
    GENERATED ALWAYS AS (payload ->> 'kind') STORED;
  CREATE INDEX events_kind_idx ON events (kind);
`;

const schema = buildSchema(sql, pg);
console.log(JSON.stringify({
  steps: parse(sql, pg).map(s => s.kind),
  columns: schema.getTable("events").columns.map(c => c.name),
  indexes: schema.indexes.map(i => i.name.join("."))
}));
```

```json
{
  "steps": ["CreateTable", "AlterTable", "CreateIndex"],
  "columns": ["id", "payload", "kind"],
  "indexes": ["events_kind_idx"]
}
```

Pass the parsed statements to `generate` to render SQL in the same dialect. Whitespace and comments can change. [Replay migrations](docs/migrations.md) or [inspect the schema model](docs/schema-builder.md).

## How the engine works

```mermaid
flowchart TD
  sql["SQL + versioned target"] --> tokens["Lexer and dialect parser"]
  tokens --> ast["Statement and expression AST"]
  ast --> gen["generate · SQL text"]
  ast --> replay["Schema replay"]
  replay --> model["Tables, indexes and constraints"]
  model --> deps["Dependency graph"]
  model --> validation["Semantic validation"]
  registry["Built-in registries + optional PostgreSQL manifest"] --> infer["Expression type inference"]
  infer --> validation
  validation --> report["Types, conversion risks and diagnostics"]
```

| Developer question | Start with | Guide |
| --- | --- | --- |
| Where in the source did this expression occur? | `parse`, `tokenize` | [Source spans](docs/parsing.md) |
| Is this JSON path fixed or bound at runtime? | `parseExpression`, `resolveJsonPath` | [JSON paths](docs/json-paths.md) |
| Can the destination column hold this expression? | `inferExpression` | [Type inference](docs/type-inference.md) |
| Which columns depend on a value? | `buildSchema` | [Dependency graph](docs/dependency-graph.md) |
| Does this target allow a generated expression? | `validateSchema` | [Diagnostics](docs/validation.md) |

**Validation has three outcomes.** `true` means no errors or warnings were found. `false` means a confirmed error. `null` means unresolved warnings remain. Require `valid === true` for a clean static check and verify deployment SQL on the target server.

## Dialect coverage

| Target | Tested versions | Examples |
| --- | --- | --- |
| [MySQL](docs/mysql.md) | 9.7, 26.7, 26.10 | SQL modes, character sets, signedness, generated columns, implicit foreign key indexes |
| [PostgreSQL](docs/postgresql.md) | 18, 19 | JSONB, arrays, search paths, domains, operators and casts |

Pin a target version when reviewing migrations. For custom PostgreSQL types, [capture a catalog manifest](docs/extensions.md) using the application's role and search path. Discovery needs a connection. Analysis can use the exported JSON offline. Treat the manifest as sensitive.

### Choosing a parser

Both SQL DDL Kit and `node-sql-parser` parsed the MySQL example above. Choose SQL DDL Kit when you need to follow the dependency into an index or replay a migration. For general queries, consider `node-sql-parser` or `pgsql-ast-parser`. For Draft 7 output, see `sql-ddl-to-json-schema`.

[Compare the four libraries on the same SQL](docs/comparison.md) · [Check detailed dialect rules](docs/dialect-reference.md)

## Verification

The [Docker matrix](packages/core/VERIFICATION.md) covers 54 combinations of suite and server version. Tests execute SQL on disposable databases and compare acceptance, generated values and catalog metadata. The fixtures include Quartz, Mattermost, Temporal, Zabbix, pgvector and PostGIS.

For Zabbix 7.0.9, the suite executes original and regenerated DDL in separate namespaces and compares **203 tables, 1,570 columns, 312 explicit indexes and 272 foreign keys** per target. Seed data and routines are excluded.

## Performance

Local measurements on Node 26.3.1 under WSL with an Intel Core i7-12700H. Each input has 5,000 synthetic tables and 15,000 statements. Times are medians of three runs.

| Dialect | Parse | Replay | Validate | Peak RSS |
| --- | ---: | ---: | ---: | ---: |
| MySQL | 343 ms | 510 ms | 578 ms | 387 MiB |
| PostgreSQL | 414 ms | 476 ms | 777 ms | 384 MiB |

Replay and validation each include parsing. Peak RSS includes Node, the retained input AST and earlier stages. [Reproduce the benchmark](docs/performance.md) · [Read the memory tests](packages/core/ENDURANCE.md)

## Where the model stops

- Table DDL and supported migrations are the focus. General queries, stored programs, triggers, grants, schema comparison and automatic migration generation are outside the current contract.
- SQL generation preserves supported statements within one dialect. Permissions, data values and extension implementation details can change server behavior.
- For untrusted input, set `maxInputLength` and `maxTokens`. Both default to unlimited. Bound standalone JSON paths separately and use process isolation for hard resource limits.

## Development

Use Node 26 for the full toolchain. Run commands from the repository root.

```sh
git clone https://github.com/Lior-Altarescu/sql-ddl-kit.git
cd sql-ddl-kit
npm ci
npm test
npm run test:docs
```

The [core workspace](packages/core) contains the parser, CLI and database fixtures. See [contributing](CONTRIBUTING.md) for local secret protection and [verification](packages/core/VERIFICATION.md) for Docker prerequisites.

## JSON Schema generator

Install [sql-ddl-kit-json-schema](packages/json-schema/README.md) separately to turn MySQL and PostgreSQL migrations into JSON Schema Draft 2020-12 or Draft 7. The generator installs the parser automatically.

```sh
npm install sql-ddl-kit-json-schema
```

Choose `select` for complete rows, `insert` for create requests or `update` for partial changes. The MySQL example excludes a database-generated SHA-256 hash from requests. The PostgreSQL example translates an enum, an array and a CHECK added by a migration.

From a repository checkout, run `npm ci` followed by `npm run test:json-schema` for conversion and package tests or `npm run test:json-schema:live` for Docker comparisons.

## Roadmap

Priorities for the 0.x series include expanding differential tests and improving expression inference. These are proposed directions. Track shipped behavior in the [changelog](CHANGELOG.md).

[Report a vulnerability privately](SECURITY.md) · [Compatibility policy](packages/core/COMPATIBILITY.md) · [MIT license](LICENSE)
