![SQL DDL Kit — MySQL, PostgreSQL and TypeScript](docs/assets/banner.svg)

[![npm version](https://img.shields.io/npm/v/sql-ddl-kit?label=parser&color=087e70)](https://www.npmjs.com/package/sql-ddl-kit)
[![JSON Schema on npm](https://img.shields.io/npm/v/sql-ddl-kit-json-schema?label=JSON%20Schema&color=31648c)](https://www.npmjs.com/package/sql-ddl-kit-json-schema)
[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/sql-ddl-kit)](packages/core/package.json)
[![Package size](https://img.shields.io/npm/unpacked-size/sql-ddl-kit)](packages/core/PERFORMANCE.md)
[![Runtime dependencies](https://img.shields.io/badge/runtime_deps-0-087e70)](packages/core/package.json)
[![MIT license](https://img.shields.io/npm/l/sql-ddl-kit)](LICENSE)

# SQL DDL Kit

**Which index depends on a JSON key? What can a client insert? Will an index build block writes?** SQL DDL Kit answers these questions from MySQL and PostgreSQL DDL. Parse once, then use the same schema model for validation, JSON Schema generation and change review. The core parser runs offline.

[Quick start](#quick-start) · [JSON Schema](#json-schema-generator) · [Guides](docs/README.md) · [Upgrade to 0.2](docs/migration-0.2.md) · [API](packages/core/API.md) · [Compatibility](docs/compatibility.md) · [Comparison](docs/comparison.md) · [Benchmarks](#performance) · [Deployment](#deployment-to-npm)

> **Follow a release from source to npm** · [19 passing CI jobs](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/runs/50129455814) → [Approved deployment](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/runs/50130601857) → [JSON Schema 0.1.1](https://www.npmjs.com/package/sql-ddl-kit-json-schema/v/0.1.1) → [Signed provenance](https://search.sigstore.dev/?logIndex=4452285515)

## Choose a package

| What you need | Package | Version in this repository |
|---|---|---|
| Type a schema consumer or write a plugin | [sql-ddl-kit-types](packages/types/README.md) | 0.1.0 |
| Parse DDL, replay migrations or trace column dependencies | [sql-ddl-kit](packages/core/README.md) | 0.2.0 |
| Generate JSON Schema for rows, inserts and updates | [sql-ddl-kit-json-schema](packages/json-schema/README.md) | 0.2.0 |
| Compare two schemas and review SQL, risk and rollback | [sql-ddl-kit-diff](packages/diff/README.md) | 0.1.0 |

Core re-exports the [shared declarations](packages/types/README.md). A TypeScript tool that only reads the model can import `Schema` directly from `sql-ddl-kit-types` without loading a parser. The generator and diff plugins each depend on core and work independently.

See the [Ajv validation example](packages/json-schema/README.md#validate-an-insert-with-ajv) for request validation. Both companion packages use the same in-memory model. If you already call `buildSchema`, pass the result to `fromSchema` for JSON Schema generation or pass two models to `compareTables` for a structural comparison.

## Configure once and reuse a schema

Install the runtime packages for the full example. Core brings in the shared declarations automatically.

```sh
npm install sql-ddl-kit sql-ddl-kit-json-schema sql-ddl-kit-diff
```

Run `npm ci` and `npm run test:kit` from a checkout to build all four packages and exercise them together in an isolated consumer. The example below uses core 0.2.x and both plugins.

```ts
import { DDLKit } from "sql-ddl-kit";
import { jsonSchema } from "sql-ddl-kit-json-schema";
import { diff } from "sql-ddl-kit-diff";

const kit = new DDLKit({ dialect: "postgresql", version: "18" })
  .use(jsonSchema)
  .use(diff);

const source = kit.buildSchema("CREATE TABLE docs(id INT PRIMARY KEY);");
const desired = kit.buildSchema("CREATE TABLE docs(id INT PRIMARY KEY, title TEXT);");

const validation = kit.validate(desired);
const insert = kit.jsonSchema(desired, { mode: "insert" });
const result = kit.diff(source, desired);
// result.sql is ALTER TABLE "docs" ADD COLUMN "title" TEXT;
```

Register only the plugins you use. Register the diff plugin before preparing extended definitions. Inspect `schema.objects` for routines, grants, policies and other database objects. Each receives the same database settings. The [API guide](packages/core/API.md#configured-instances) explains model ownership and replay. See the [implementation plan](docs/kit-plan.md).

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
  sql["SQL + database config"] --> tokens["Lexer and dialect parser"]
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
| Does this config allow a generated expression? | `validateSchema` | [Diagnostics](docs/validation.md) |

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

## Deployment to npm

**How do you know the package you installed came from the code you reviewed?** Each package has its own release workflow. All four workflows bind publication to a specific commit, a successful CI run and an approved version. The diagram shows trusted publishing. An initial owner-authenticated release may precede publisher registration.

```mermaid
flowchart LR
  A[Commit on main] --> B[Production checks]
  B --> C{Owner approval}
  C -->|Approved| D[Verify SHA and version]
  D --> E[Build and scan tarball]
  E --> F[Publish via OIDC]
  F --> G[npm + signed provenance]
```

| Release gate | What it checks |
|---|---|
| Compatibility | Node.js 22, 24 and 26 jobs exercise the packages. Docker jobs compare behavior with real MySQL and PostgreSQL servers. |
| Source integrity | After approval in `npm-production`, the workflow checks that the selected commit is still the tip of `main`, that its push CI passed and that the requested version matches the package manifest. |
| Artifact integrity | The release job tests the package, audits dependencies and scans the packed archive for secrets. It passes that same tarball to `npm publish` with lifecycle scripts disabled. |
| Publisher identity | GitHub Actions authenticates to npm with a short-lived OIDC identity. The workflow needs no stored npm publishing token. Signed provenance links the artifact to its source and build. |

Review the workflows in dependency order. Start with [shared types](.github/workflows/publish-types.yml), then [core](.github/workflows/publish.yml), followed by [JSON Schema](.github/workflows/publish-json-schema.yml) and [diff](.github/workflows/publish-diff.yml). The release checks reject a locked package or missing dependency version. For a concrete example, trace [commit 41339e1](https://github.com/Lior-Altarescu/sql-ddl-kit/commit/41339e1fa19e86333628f2a8e63f77c62e927ec9) to the [0.1.1 release](https://github.com/Lior-Altarescu/sql-ddl-kit/releases/tag/sql-ddl-kit-json-schema-v0.1.1).

### Verify an installed release

Run these commands in an empty directory with a current npm CLI. The final command checks registry signatures and available provenance attestations for the installed dependency tree. Provenance establishes where the artifact was built. The [database tests](#verification) provide separate evidence about its behavior.

```sh
npm init -y
npm install --ignore-scripts --save-exact sql-ddl-kit-json-schema@0.1.1
npm audit signatures
```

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

## Schema diff preview

Suppose a migration adds a column and an index, then removes a temporary staging column. The [schema diff package](packages/diff/README.md) reports the new column and index. The staging column never appears in the final schema, so it produces no change.

Use `diffSchemas` to get SQL, per-change risk and rollback guidance in one object. The result includes `identical: true` when the schemas match. For a live database, `assessImpact` reads catalog estimates for affected tables. A small table and a million-row table can require very different deployment windows for the same index. `runPreflight` checks the actual rows for incompatible values.

The [diff guide](packages/diff/README.md) covers the public API, [a shelf-aware JSON document lookup](packages/diff/examples/editions.js) and verification against independently built schemas. The plugin uses core 0.2.x and generates SQL for review. Your deployment tool controls execution.

For the same secondary index on the example editions table, the standard DDL has different effects on writes.

| Database | Expected work | `table_locks` | `risk.level` |
| --- | --- | --- | --- |
| MySQL InnoDB | In-place index build | `none` | `medium` |
| PostgreSQL | Index scan and build without rewriting the table | `writes_blocked` | `high` |

These predictions describe the main operation. Metadata locks can still wait, and a missing storage engine can leave the prediction unresolved.

## Roadmap

Priorities for the 0.x series include expanding differential tests and improving expression inference. These are proposed directions. Track shipped behavior in the [changelog](CHANGELOG.md).

[Report a vulnerability privately](SECURITY.md) · [Compatibility policy](packages/core/COMPATIBILITY.md) · [MIT license](LICENSE)
