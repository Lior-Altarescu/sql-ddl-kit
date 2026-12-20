![SQL DDL Kit for MySQL and PostgreSQL](docs/assets/overview.svg)

[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/sql-ddl-kit?color=2563eb)](https://www.npmjs.com/package/sql-ddl-kit)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-108668)](packages/core/package.json)
[![License](https://img.shields.io/badge/license-MIT-854dcb)](LICENSE)

# SQL DDL Kit

Turn MySQL and PostgreSQL table definitions into a schema you can inspect, validate and compare. Work offline in JavaScript or TypeScript.

[Quick start](#quick-start) · [Examples](#one-schema-three-questions) · [Guides](docs/README.md) · [API](packages/core/API.md) · [Upgrade](docs/migration-0.2.md)

## Quick start

```sh
npm install sql-ddl-kit
```

```js
import { DDLKit } from "sql-ddl-kit";

const kit = new DDLKit({ dialect: "mysql", version: "8.4" });
const schema = kit.buildSchema("CREATE TABLE docs(id INT PRIMARY KEY);");
console.log(kit.validate(schema).valid);
```

```text
true
```

For PostgreSQL, use `{ dialect: "postgresql", version: "18" }`. Pin the database version so the parser uses the right types and functions.

## Choose a package

| Package | Use it to |
| --- | --- |
| 🔵 [sql-ddl-kit](packages/core/README.md) | Parse SQL, replay DDL and trace dependencies |
| 🟠 [sql-ddl-kit-json-schema](packages/json-schema/README.md) | Describe a row, insert request or partial update |
| 🟢 [sql-ddl-kit-diff](packages/diff/README.md) | Preview SQL, risk and rollback between two schemas |
| 🟣 [sql-ddl-kit-types](packages/types/README.md) | Write a typed plugin or consume a model without runtime code |

## One schema, three questions

Which columns can a client send? Is the definition valid? What SQL would add a column?

```sh
npm install sql-ddl-kit sql-ddl-kit-json-schema sql-ddl-kit-diff
```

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

The diff plugin returns SQL for review. It never runs the statements. Check `result.risk.level` and the `table_locks` value for each change before deploying.

## Trace a JSON key to its index

If a client renames `metadata.path`, the database index still refers to the old path through a generated column.

```mermaid
flowchart LR
  a["metadata → $.path"] --> b["LOWER → SHA2"] --> c["edition_code"] --> d["idx_edition_code"]
  style a fill:#bcefe6,color:#133b37,stroke:#249483
  style b fill:#c2ddff,color:#173256,stroke:#4386c4
  style c fill:#fce3b8,color:#4e3119,stroke:#d5954e
  style d fill:#e8d8ff,color:#3e245c,stroke:#965bd7
```

<details>
<summary>Run the MySQL 8.4 dependency example</summary>

```js
import { buildSchema } from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "8.4" };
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

[Explore the graph](docs/dependency-graph.md) · [View the AST](packages/core/examples/editions.ast.json)

</details>

## Supported databases

| Engine | Version strings |
| --- | --- |
| [MySQL](docs/mysql.md) | `8.4` LTS · `9.7` · `26.7` · `26.10` |
| [PostgreSQL](docs/postgresql.md) | `18` · `19` |

Offline analysis cannot establish the state of live rows or guarantee lock durations. See [compatibility](docs/compatibility.md), [extension discovery](docs/extensions.md) and [database verification](packages/core/VERIFICATION.md).

## Development

```sh
npm ci
npm run test:kit
npm run test:kit:live  # requires Docker
```

The [CI matrix](.github/workflows/ci.yml) tests Node.js 22, 24 and 26. It checks package installs, coverage, runtime behavior and DDL against disposable databases.

<details>
<summary>How releases reach npm</summary>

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

Run these commands in an empty directory with a current npm CLI. The final command checks registry signatures and available provenance attestations for the installed dependency tree. Provenance establishes where the artifact was built. The [database tests](#development) provide separate evidence about its behavior.

```sh
npm init -y
npm install --ignore-scripts --save-exact sql-ddl-kit-json-schema@latest
npm audit signatures
```

</details>

[Contribute](CONTRIBUTING.md) · [Benchmarks](docs/performance.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT](LICENSE)
