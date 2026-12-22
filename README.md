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
console.log(kit.validate("CREATE TABLE docs(id INT PRIMARY KEY);").valid);
```

```text
true
```

For PostgreSQL, use `{ dialect: "postgresql", version: "18" }`. Pin the database version so the parser uses the right types and functions.

## Choose a package

| Package | Use it to | Published version |
| --- | --- | --- |
| 🔵 [sql-ddl-kit](packages/core/README.md) | Parse SQL, replay DDL and trace dependencies | [![sql-ddl-kit on npm](https://img.shields.io/npm/v/sql-ddl-kit?label=npm)](https://www.npmjs.com/package/sql-ddl-kit) |
| 🟠 [sql-ddl-kit-json-schema](packages/json-schema/README.md) | Convert table definitions into JSON Schema | [![sql-ddl-kit-json-schema on npm](https://img.shields.io/npm/v/sql-ddl-kit-json-schema?label=npm)](https://www.npmjs.com/package/sql-ddl-kit-json-schema) |
| 🟢 [sql-ddl-kit-diff](packages/diff/README.md) | Preview SQL, risk and rollback between two schemas | [![sql-ddl-kit-diff on npm](https://img.shields.io/npm/v/sql-ddl-kit-diff?label=npm)](https://www.npmjs.com/package/sql-ddl-kit-diff) |
| 🟣 [sql-ddl-kit-types](packages/types/README.md) | Write a typed plugin or consume a model without runtime code | [![sql-ddl-kit-types on npm](https://img.shields.io/npm/v/sql-ddl-kit-types?label=npm)](https://www.npmjs.com/package/sql-ddl-kit-types) |

**New in [Diff 0.3.0](packages/diff/README.md#mysql-migration-review)** · Inspect individual statements, separate possible data loss from operational cost and combine compatible MySQL ALTER operations.

## One schema, three questions

What does a complete row look like? Is the definition valid? What SQL would add a column?

```sh
npm install sql-ddl-kit sql-ddl-kit-json-schema sql-ddl-kit-diff
```

```ts
import { DDLKit } from "sql-ddl-kit";
import { JSONSchemaGenerator } from "sql-ddl-kit-json-schema";
import { SchemaDiff } from "sql-ddl-kit-diff";

const config = { dialect: "postgresql", version: "18" } as const;
const current = "CREATE TABLE docs(id INT PRIMARY KEY);";
const desired = "CREATE TABLE docs(id INT PRIMARY KEY, title TEXT);";

const kit = new DDLKit(config);
const statements = kit.parse(desired);

const generator = new JSONSchemaGenerator(config);
const rows = generator.generate(desired);

const diff = new SchemaDiff(config);
const result = diff.compare(current, desired);
// result.sql is ALTER TABLE "docs" ADD COLUMN "title" TEXT;
```

Each package accepts SQL directly. For a comparison alone, install only `sql-ddl-kit-diff`. Review `result.risk.level` and each change’s `table_locks` before using the SQL.

## Is this a rename?

**A changed column name means a drop and an addition.** On MySQL and PostgreSQL, `compare()` matches columns by name. Replacing `email` with `email_address` would discard the addresses even when both columns have the same type and position. The preview marks that change **critical** and returns `rollbackSQL: null`.

```mermaid
flowchart LR
  A["Two CREATE TABLE statements"] --> B{"Same column name?"}
  B -->|No| C["DROP + ADD · critical"]
  B -->|Yes| D["Compare type, attributes and position"]
  C --> E["Review risk"]
  D --> E
  style A fill:#dbeafe,color:#172554,stroke:#2563eb
  style B fill:#fef3c7,color:#451a03,stroke:#d97706
  style C fill:#ffe4e6,color:#881337,stroke:#e11d48
  style D fill:#dcfce7,color:#14532d,stroke:#16a34a
  style E fill:#ede9fe,color:#4c1d95,stroke:#7c3aed
```

If you intend to preserve the values, use the [explicit rename API](packages/diff/README.md#review-a-possible-rename). A simple replacement can share one ALTER statement. Changes involving indexes or constraints can require multiple statements.

Try [the offline review program](examples/review.mjs) from a built checkout. Both commands print SQL, risk, rollback guidance, validation findings and complete row schemas.

```sh
npm run build:kit
node examples/review.mjs mysql 8.4 examples/authors/current.sql examples/authors/desired.sql
node examples/review.mjs postgresql 19 examples/authors/current.sql examples/authors/desired.sql
```

The example replaces a required column without a default. PostgreSQL rejects this operation on a populated table. Check `result.identical` first. Empty SQL with `identical: false` means the plan needs review. Check `validation.complete` before relying on validation results.

## Review MySQL migrations

Diff 0.3.0 supports MySQL `8.4`, `9.7`, `26.7` and `26.10`. The badges above follow npm’s latest published versions. To try the example from source, run `npm run build:kit` first.

MySQL can include a redundant character set in `SHOW CREATE TABLE` after a migration. The diff compares known collations and inherited defaults so equivalent definitions produce an empty second diff. It preserves primary key prefix lengths, uses `ALTER INDEX` for visibility changes and restores the server default when you remove an explicit `ROW_FORMAT`.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const current = "CREATE TABLE notes(body VARCHAR(80)) ENGINE=InnoDB CHARSET=utf8mb4 ROW_FORMAT=COMPRESSED;";
const desired = "CREATE TABLE notes(body VARCHAR(80)) ENGINE=InnoDB CHARSET=utf8mb3; CREATE TABLE tags(id INT);";
const plan = diffSchemas(current, desired, { dialect: "mysql", version: "8.4" }, {
  reviewOnly: true,
  structuredStatements: true,
});
console.log(plan.risk.level, plan.statements.every(s => s.reviewOnly));
```

```text
critical true
```

**Keep review SQL out of automatic deployment.** The example converts notes to utf8mb3, resets its row format to the server default and creates tags. The conversion can lose four-byte characters. Every statement in this plan carries the review flag, including the new table. The default planner blocks it. With `reviewOnly: true`, inspect `plan.sql` and `plan.risk.changes` before deciding whether to proceed.

Set `structuredStatements: true` to get ordered MySQL statements with their own changes, review flags and risk estimates. For example, adding a column to a compressed table can require a rebuild even when `dataLoss` is false. Use `combineCompatibleAlters: true` to group eligible column additions or remove partitioning together with a primary key replacement and column drop. Catch `MigrationReviewError` to check whether review SQL is available.

Use `ignoreColumnOrder: true` to skip physical column moves or `mysqlAlterIndexes: true` to express secondary index changes as `ALTER TABLE` clauses. See [MySQL migration review](packages/diff/README.md#mysql-migration-review) for generated column support and conversion limits. The [Skeema comparison](packages/diff/README.md#compare-mysql-planning-with-skeema) explains how to reproduce the timing and safety checks.

## What happens when a formula changes?

Changing `price + tax` to `price + coalesce(tax, 0)` changes what authors see when tax is missing. [Walk through the generated DDL, table rewrite risk and JSON Schema output](docs/migration-0.3.md) for a single pricing change.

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
  B --> H{New stable version?}
  H -->|Yes| C{Owner approval}
  H -->|No| I[Skip publication]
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

After a successful push build on `main`, GitHub Actions compares each public workspace version with npm. A new stable version above `latest` automatically requests deployment through `npm-production`. The configured reviewers still approve publication. Existing versions are skipped. A source change alone does not bump a package version. See the [release checklist](RELEASING.md) for setup and manual retries.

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
