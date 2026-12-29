# SQL DDL Kit

[![Production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-854dcb)](LICENSE)

Inspect MySQL and PostgreSQL schemas, preview migrations and generate JSON Schema from SQL. Run offline with Node.js 22+.

## Which index depends on a JSON field?

Your application is renaming `metadata.path`. The index definition only mentions `edition_code`. Follow the dependency through the generated column before you ship the change.

```sh
npm install sql-ddl-kit
```

```js
import { buildSchema } from "sql-ddl-kit";

const { dependencyGraph: graph } = buildSchema(`
  CREATE TABLE editions (
    metadata JSON NOT NULL,
    edition_code CHAR(64) AS (SHA2(LOWER(metadata ->> '$.path'), 256)) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`, { dialect: "mysql", version: "8.4" });

const source = graph.column("editions", "metadata");
console.log(graph.dependentsOf(source.id).map(node => node.name).join(" → "));
```

```text
$.path → LOWER → SHA2 → edition_code → idx_edition_code
```

## Four packages, one schema model

| Task | Package and examples |
| --- | --- |
| Parse SQL, replay migrations and trace dependencies | [sql-ddl-kit](packages/core/README.md) |
| Preview migration SQL, data loss and locking risks | [sql-ddl-kit-diff](packages/diff/README.md) |
| Generate a JSON Schema for complete database rows | [sql-ddl-kit-json-schema](packages/json-schema/README.md) |
| Build typed plugins with shared TypeScript declarations | [sql-ddl-kit-types](packages/types/README.md) |

**MySQL** 8.4, 9.7, 26.7, 26.10 · **PostgreSQL** 18, 19 · [Compatibility and limits](docs/compatibility.md)

[Guides](docs/README.md) · [API](packages/core/API.md) · [Migration walkthrough](docs/migration-0.3.md) · [Benchmarks](docs/performance.md) · [Verification](packages/core/VERIFICATION.md) · [Contributing](CONTRIBUTING.md)
