# Combine plugins on one schema model

Use the diff and JSON Schema plugins together to validate a table, generate a row schema and preview a migration with the same database settings. [Install the packages](migration-1.md) before running the example.

## One configuration for three operations

This example adds a nullable column to an existing table. Switch the configuration to `{ dialect: "mysql", version: "9.7" }` for MySQL. The diff contains the dialect's SQL, risk and rollback guidance. Running this code makes no database changes.

```ts
import { DDLKit } from "sql-ddl-kit";
import { jsonSchema } from "sql-ddl-kit-json-schema";
import { diff } from "sql-ddl-kit-diff";

const kit = new DDLKit({ dialect: "postgresql", version: "18" })
  .use(diff)
  .use(jsonSchema);
const source = kit.buildSchema("CREATE TABLE books(id INT PRIMARY KEY);");
const desired = kit.buildSchema("CREATE TABLE books(id INT PRIMARY KEY, title VARCHAR(100));");
const validation = kit.validate(desired);
if (!validation.valid) throw new Error("Schema validation failed");
const rows = kit.jsonSchema(desired);
const plan = kit.diff(source, desired);
console.log(rows.schemas.books, plan.sql, plan.risk, plan.rollbackSQL, plan.rollbackReason);
```

Keep the return value of `.use()` so TypeScript sees the registered methods. Register the diff plugin before building models with supported extended definitions. Reuse each model only with the instance that built it. For a different database configuration, rebuild from SQL. A JSON round trip loses model methods and ownership.

## Read the lock prediction

Inspect `table_locks` on each change. The values are `none`, `writes_blocked`, `reads_and_writes_blocked`, or `null` when the effect is unresolved or inapplicable. Treat `null` separately from `none`. Native lock names are internal and cannot be recovered from these values.

Both `kit.diff(source, desired)` and `diffSchemas(source, desired, config)` generate ordinary index DDL. Existing execution hints in input histories do not carry over. Inspect `risk.changes` for expected lock behavior. PostgreSQL standard index creation blocks writes. A MySQL prediction depends on the engine and physical table state.

## Changes to review

- **TypeScript** · Check exhaustive switches and annotations around `parse`, `Statement`, `AlterTable` and `AlterAction`. Use `DatabaseConfig`, `MySQLConfig` or `PostgreSQLConfig` for new code. The existing `Target` alias remains available. Core re-exports shared declarations. Plugin authors can use `import type` from `sql-ddl-kit-types` directly.
- **Validation** · Review `unvalidatedObjects` even when validation succeeds. The relational validator cannot establish the behavior of a stored routine or grant. JSON Schema describes row data. Access control remains a database responsibility.
- **Data handling** · Models are frozen and the instance retains source text for replay while a model is live. Treat both as sensitive. For supported PostgreSQL dumps, opt into `ignoreSourceInserts` only when skipping literal seed rows is intentional. Desired-side inserts are rejected.
- **Risk** · A fast metadata operation can still destroy data. Review the level and reasons for each change. MySQL reports the algorithm and PostgreSQL reports whether the table is rewritten. Rollback SQL cannot restore deleted data. Identical schemas have an empty change list and a null risk level.

See the [working example](../examples/kit.mjs), [diff guide](../packages/diff/README.md) and [release checks](../RELEASING.md).
