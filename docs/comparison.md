# Which parser fits the job?

Two parsers can accept the same SQL and answer different questions. For the MySQL `editions` example, both SQL DDL Kit and node-sql-parser retain the generated expression and its index. SQL DDL Kit also lets you start at `metadata` and ask which objects depend on it.

## Six probes against published versions

| Input | SQL DDL Kit 0.1.0 | node-sql-parser 5.4.0 | sql-ddl-to-json-schema 6.0.1 | pgsql-ast-parser 12.0.2 |
| --- | --- | --- | --- | --- |
| MySQL · basic table | Parsed | Parsed | Parsed | — |
| MySQL · JSON column | Parsed | Parsed | Parsed | — |
| MySQL · indexed JSON hash | Parsed | Parsed | Rejected | — |
| PostgreSQL · JSONB column | Parsed | Parsed | — | Parsed |
| PostgreSQL · three-statement migration | Parsed | Rejected | — | Parsed |
| PostgreSQL · JSONB query | Rejected | Parsed | — | Parsed |

**Parsed** means the library returned the expected statement count. **Rejected** means a syntax error was thrown. A dash marks a dialect outside the package's stated scope. No score is assigned. Each result applies to one input. The probes measure neither full dialect coverage nor database correctness.

## What the output actually contains

- **Trace a generated value.** [SQL DDL Kit](../packages/core/API.md) resolves the path from `metadata` through `$.path`, `LOWER`, `SHA2` and `edition_code` to `idx_edition_code`. [node-sql-parser](https://github.com/taozhi8833998/node-sql-parser) also preserves both function calls, the JSON extraction operator, the hash width, virtual storage and the indexed column in its MySQL AST. It accepts the standalone PostgreSQL query as well.
- **Generate JSON Schema.** [sql-ddl-to-json-schema](https://github.com/duartealexf/sql-ddl-to-json-schema) produces a Draft 7 schema from the basic MySQL table. The required `name VARCHAR(80)` becomes a required property with `maxLength` 80. The converter accepts the separate JSON-column probe but rejects the indexed hash at `GENERATED`. SQL DDL Kit does not emit JSON Schema.
- **Read a PostgreSQL migration or query.** SQL DDL Kit replays the migration into a table with columns `id`, `payload`, `kind` and an index named `events_kind_idx`. [pgsql-ast-parser](https://github.com/oguimbal/pgsql-ast-parser) retains the stored generated expression in the ALTER statement and can regenerate and reparse the separate `SELECT`. SQL DDL Kit rejects that standalone query. node-sql-parser rejects this migration at `ALWAYS` in the added column.

## Reproduce the comparison

Run this from the repository root with Bash, Node and npm registry access. The recorded run used Node 26.3.1 and npm 12.0.1.

```sh
bash scripts/comparison/run.sh
```

The [runner](../scripts/comparison/run.sh) copies the [pinned lockfile](../scripts/comparison/package-lock.json) into a temporary directory and runs `npm ci --ignore-scripts`. It uses published packages, including SQL DDL Kit 0.1.0, independently of the current checkout. It leaves workspace dependencies unchanged and removes the temporary directory on exit.

The [probe source](../scripts/comparison/compare.mjs) contains all six SQL inputs and the assertions behind the table. Each adapter uses its package's public parser interface. SQL DDL Kit targets MySQL 26.10 and PostgreSQL 19. The other packages use the corresponding dialect without a server-version setting. The script checks the recorded rows and selected output fields, and exits unsuccessfully if they differ. For live database comparisons, see [verification](../packages/core/VERIFICATION.md).
