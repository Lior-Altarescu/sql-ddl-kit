# SQL DDL Kit

[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![License MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-417E38.svg)](packages/core/package.json)

**Trace a JSON field through a generated column to its index. Replay a migration. Check the result against a specific MySQL or PostgreSQL version.** SQL DDL Kit does all three from SQL text, without opening a database connection.

[Quick start](#quick-start) · [API reference](packages/core/API.md) · [Dialect support](packages/core/README.md#tested-scope) · [Verification](packages/core/VERIFICATION.md) · [Limits](#where-the-model-stops)

| Package | Runtime | Format | Runtime dependencies | Status |
| --- | --- | --- | --- | --- |
| [`sql-ddl-kit`](packages/core) | Node.js 22+ | ESM with TypeScript declarations | None | [0.1.0 preview](https://github.com/Lior-Altarescu/sql-ddl-kit/releases/tag/sql-ddl-kit-v0.1.0) |

## Quick start

Install the verified [GitHub release](https://github.com/Lior-Altarescu/sql-ddl-kit/releases/tag/sql-ddl-kit-v0.1.0) in a Node.js 22+ project. npm registry publication is pending.

```bash
base=https://github.com/Lior-Altarescu/sql-ddl-kit/releases/download/sql-ddl-kit-v0.1.0
curl -fsSLO "$base/sql-ddl-kit-0.1.0.tgz"
curl -fsSLO "$base/SHA256SUMS"
sha256sum -c SHA256SUMS && npm install ./sql-ddl-kit-0.1.0.tgz
```

For a source checkout, use Node 26 for the full development toolchain.

```bash
git clone https://github.com/Lior-Altarescu/sql-ddl-kit.git
cd sql-ddl-kit
npm ci
npm run build
```

Save the following as `example.mjs` in the repository root and run `node example.mjs`.

### Which index depends on a JSON key?

The index below mentions only `edition_code`. A change to the structure of `metadata` can still change every indexed value.

```js
import { buildSchema, validateSchema } from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" };
const sql = `
  CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    metadata JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(metadata ->> '$.path'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`;

const report = validateSchema(sql, mysql);
if (report.valid !== true) throw new Error(JSON.stringify(report.diagnostics));

const { dependencyGraph: graph } = buildSchema(sql, mysql);
const column = graph.column("editions", "metadata");
if (!column) throw new Error("Missing editions.metadata");

console.log(graph.dependentsOf(column.id).map(node => node.name));
// [ '$.path', 'LOWER', 'SHA2', 'edition_code', 'idx_edition_code' ]
```

```mermaid
flowchart LR
  A["editions.metadata · JSON"] --> B["$.path"]
  B --> C["LOWER()"]
  C --> D["SHA2(…, 256)"]
  D --> E["edition_code · CHAR(64)"]
  E --> F["idx_edition_code"]
```

Edges run from a dependency to its consumer. Use `dependentsOf` to trace the impact of changing a source and `dependenciesOf` to walk back from a consumer. Both traverse indirect links. Node IDs are local to one graph.

Inspect the [full MySQL AST](packages/core/examples/editions.ast.json), [dependency graph](packages/core/examples/editions.dependencies.json) or [PostgreSQL equivalent](packages/core/examples/editions.postgresql.ast.json).

### What does the schema look like after a migration?

`parse` preserves the statements in execution order. `buildSchema` applies supported changes to an initially empty in-memory schema. Include the starting DDL before the migrations.

```js
import { parse, generate, buildSchema } from "sql-ddl-kit";

const pg = { dialect: "postgresql", version: "19" };
const migration = `
  CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);
  ALTER TABLE events ADD COLUMN kind text
    GENERATED ALWAYS AS (payload ->> 'kind') STORED;
  CREATE INDEX events_kind_idx ON events (kind);
`;

const statements = parse(migration, pg);
console.log(statements.map(s => s.kind));
// [ 'CreateTable', 'AlterTable', 'CreateIndex' ]

const schema = buildSchema(migration, pg);
console.log(schema.getTable("events").columns.map(c => c.name));
// [ 'id', 'payload', 'kind' ]

const regenerated = generate(statements, pg);
console.log(buildSchema(regenerated, pg).indexes.length);
// 1
```

Generation renders the supplied statements in the selected dialect. Whitespace and comments can change. SQL DDL Kit does not execute the SQL, compare two schemas or invent a migration between them.

## Choosing an API

| Question | Entry point | Result |
| --- | --- | --- |
| Where did this token or statement come from? | `tokenize`, `parse` | Tokens or discriminated AST nodes with source spans |
| What does an expression reference? | `parseExpression`, `parseJsonPath`, `resolveJsonPath` | Expression trees, path segments and dynamic path information |
| Which objects survive replay? | `buildSchema` | Tables, indexes, relationships and a traversable dependency graph |
| Can the target accept this expression? | `inferExpression`, `validateSchema` | Inferred types, conversion risks and diagnostics |
| Which capabilities are known? | `getFunctions`, `getCollations`, `getExtensionTypes` | Target-specific registry entries |
| How do I render the AST? | `generate` | SQL for the selected dialect |

### Keep uncertainty visible

Use a three-way check when gating a migration. A missing parameter type or an unknown extension can leave the analyzer without enough information to decide.

| `valid` | Interpretation | Suggested handling |
| --- | --- | --- |
| `true` | No errors or warnings found | Continue to database verification |
| `false` | At least one error found | Report diagnostics and stop |
| `null` | Warnings remain without a confirmed error | Supply missing context or request review |

`complete` describes the absence of warnings. A result with a confirmed error can still be complete. Syntax errors from `parse` throw `SqlSyntaxError` with an offset, line and column. See the [API contract](packages/core/API.md) for result types and limits.

## Dialects and extensions

| Target | Tested versions | Examples of dialect-specific behavior |
| --- | --- | --- |
| MySQL | 9.7, 26.7, 26.10 | SQL modes, signedness, character sets, generated columns and implicit foreign key indexes |
| PostgreSQL | 18, 19 | Search paths, domains, casts, operator resolution, JSONB and extension types |

Pin the version in CI. For PostgreSQL installations with custom types, capture the catalog with the application role and search path. With libpq connection settings configured and `psql` installed, run this from the repository root.

```bash
node packages/core/bin/pg-catalog.js > postgres.catalog.json
```

Only discovery needs a connection. Load the manifest in a later offline process.

```js
import { readFileSync } from "node:fs";
import { postgresTarget, parse } from "sql-ddl-kit";

const manifest = JSON.parse(readFileSync("postgres.catalog.json", "utf8"));
const target = postgresTarget(manifest);
// Assumes pgvector is installed and visible to the discovery role.
const statements = parse("CREATE TABLE items (embedding vector(384))", target);
console.log(statements[0].kind);
// CreateTable
```

The manifest can expose private object names and constraint literals. Keep it out of source control and refresh it when extensions, visibility or settings change. Discovery supplies catalog metadata. Some extension behavior still requires dedicated rules. See [catalog discovery](packages/core/README.md#export-a-postgresql-catalog-for-offline-use).

## Evidence and performance

The [verification report](packages/core/VERIFICATION.md) records the server versions and test scope. Twelve Docker suites cover 54 suite and server combinations. They include checks against Quartz, Mattermost, Temporal and Zabbix, plus pgvector and PostGIS. For Zabbix, the tests execute original and regenerated DDL in separate namespaces and compare database metadata across 203 tables, 1,570 columns, 312 explicit indexes and 272 foreign keys per target.

The following [local benchmark](packages/core/PERFORMANCE.md) used 5,000 synthetic tables and 15,000 statements per dialect on Node 26.3.1 under WSL. Times are medians of three runs. Replay and validation each start from SQL and already include parsing.

| Dialect | Parse | Replay | Validate | Process peak RSS |
| --- | ---: | ---: | ---: | ---: |
| MySQL | 343 ms | 510 ms | 578 ms | 387 MiB |
| PostgreSQL | 414 ms | 476 ms | 777 ms | 384 MiB |

Peak RSS includes the runtime, catalogs, retained input AST and previous stages. Size workloads for your deployment using the [benchmark method](packages/core/PERFORMANCE.md) and [endurance report](packages/core/ENDURANCE.md).

## Working in the monorepo

The root manages npm workspaces, tooling and [CI](.github/workflows/ci.yml). The only implemented workspace is [packages/core](packages/core). Its [source](packages/core/src), [tests](packages/core/test), [CLI](packages/core/bin) and [examples](packages/core/examples) live together. Consumers import from the package root. Internal file paths may change.

Run these commands from the repository root after `npm ci`.

| Command | What it checks |
| --- | --- |
| `npm test` | Build and run unit, regression and consumer tests |
| `npm run release:check` | Coverage thresholds, [API compatibility](packages/core/COMPATIBILITY.md) and an isolated install of the packed module |
| `npm run test:matrix -- paths large` | Run the JSON path and Zabbix suites across the supported database versions |
| `npm run test:matrix` | All Docker suites, with disposable network-isolated databases |
| `npm run test:performance` | Fixed-workload CPU and memory budgets with confirmation on a fresh process |
| `npm run test:endurance` | Repeated valid and malformed requests with retained-memory checks |
| `npm run test:production` | Release, performance, endurance and database checks in sequence |
| `npm run pack:core` | Build and scan a local tarball with [Gitleaks](CONTRIBUTING.md#local-secret-protection) without publishing |

The full matrix needs Bash, Docker, curl, dpkg-deb and network access for images and checksum-verified fixtures. For a parser change, add a minimal failing input, assert the resulting structure or positioned diagnostic, then check the relevant dialect against a real server.

## Where the model stops

- Scope is table DDL and supported migrations. General query parsing, stored programs, triggers, grants and cross-dialect translation are outside the current contract.
- The analyzer can accept invalid SQL or reject valid SQL. Server settings, privileges, extension code and existing row values can change execution outcomes.
- For untrusted input, set `maxInputLength` and `maxTokens`. Both default to unlimited. Apply a separate limit to standalone JSON paths and use process isolation for hard CPU and memory budgets.
- Code coverage measures executed library paths. Consult the [detailed limitations](packages/core/README.md#limits) before using a result as a deployment gate.

## Project policies

[Contributing](CONTRIBUTING.md) · [Security reports](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)

SQL DDL Kit is an early 0.x release. Pin your version and check the changelog before upgrading.
