# Changelog

## 1.3.0 · Diff

- Diff now groups compatible MySQL ALTER TABLE operations by default. Set `combineCompatibleAlters: false` to retain the previous statement boundaries.

## 1.1.0 · Core, Types, Diff and JSON Schema

- All four npm homepages and READMEs link to the [playground](https://lior-altarescu.github.io/sql-ddl-kit/#playground) and [guides](https://lior-altarescu.github.io/sql-ddl-kit/guides/).
- The playground shows current and desired SQL together for migration previews. Package APIs and runtime behavior are unchanged.

## 1.0.0 · Core, Types, Diff and JSON Schema

- The four packages now share the 1.x compatibility policy. Core depends on Types 1.x and both plugins depend on Core 1.x.
- Configurable SQL and JSON path budgets bound parser work. Users moving from older 0.x releases should check batch sizes.
- Schema comparison normalizes numeric defaults and foreign key actions with bounded processing.
- Bookstore examples include verified outputs. The guides cover both MySQL and PostgreSQL.
- Releases verify npm signatures, archive integrity and source provenance. GitHub Actions records a CycloneDX inventory for each verified consumer install.

See [upgrading to 1.0](docs/migration-1.md) for installation, compatibility and rollout checks.

## Earlier releases

See the [0.2 migration guide](docs/migration-0.2.md) for the new shared model and TypeScript changes.

## Diff 0.3.2, Core 0.3.3, Types 0.2.3 and JSON Schema 0.4.3

- Compare PostgreSQL 18 and 19 catalogs with `introspectPostgresCatalog` and `reviewPostgresCatalog`. Review routines, triggers, policies, permissions, sequences, custom types and extensions separately from the table preview.
- Reduce repeated migrations for equivalent PostgreSQL defaults, checks, identity settings, serial columns, unnamed constraints and selected index expressions.
- Parse and generate PostgreSQL covering indexes and explicit NULL ordering. Shared types expose `CreateIndex.include` and `IndexPart.nulls`.
- Give each package standalone examples with verified output. See the [migration guide](docs/schema-diff.md) and [row conversion guide](docs/row-schemas.md).
- Core requires Types 0.2.3 or later in the 0.2 series. Both plugins require Core 0.3.3 or later in the 0.3 series.

## Diff 0.3.1, Core 0.3.2, Types 0.2.2 and JSON Schema 0.4.2

- Avoid repeated MySQL migrations for equivalent numeric defaults, CHECK expressions, generated columns and unnamed unique keys.
- Resolve MySQL encoding defaults, choose how to handle omitted table options and supply external foreign key parents through `referenceSchema`.
- Improve primary key replacements and partition changes, including incremental LIST additions. The shared AST exposes `addPartitions` and `inferredName`.
- Both plugins now require core 0.3.2 or later in the 0.3 series. Core requires types 0.2.2 or later in the 0.2 series.

## Diff 0.3.0, Core 0.3.1, Types 0.2.1 and JSON Schema 0.4.1

- Inspect MySQL statements, data-loss risk and review restrictions separately. Handle reviewable conversions with typed errors.
- Combine compatible ALTER actions, ignore column order on request and reset explicit row formats.
- Preserve primary key prefixes and index visibility. Compare effective character sets to avoid repeated migrations.
- The shared AST includes an `AlterIndexVisibility` action. Update exhaustive switches over alter actions.
- JSON Schema now requires core 0.3.1 or later in the 0.3 series.

## Diff 0.2.1

- Avoid unnecessary index and constraint changes for equivalent expressions, while preserving quoted PostgreSQL function names and changes in grouping that affect the result.
- Skip redundant comparisons for unchanged tables and avoid unnecessary dependency work for sparse changes.
- Report invalid JavaScript snapshot inputs consistently through the plugin and functional API.
- Keep MySQL AUTO_INCREMENT changes and supporting keys in one ALTER where separate statements would leave an invalid intermediate table.
- Recognize equivalent PostgreSQL identity options and preserve sequence progress when updating the cache.
- Refine MySQL VARCHAR and VARBINARY widening estimates and PostgreSQL numeric and temporal rewrite predictions.

## JSON Schema 0.4.0

- **Breaking change** — Removed `mode` and `includeIdentity` from the standalone generator, plugin and functions. Pass SQL directly to generate a complete row schema. Identity columns are included and computed columns carry `readOnly`. Existing calls with either removed option fail explicitly.

## Core 0.3.0 · JSON Schema 0.3.0 · Diff 0.2.0 · Types 0.2.0

- **Diff 0.2.0** adds `new SchemaDiff(config).compare(currentSQL, desiredSQL)`. It matches columns by name on both databases. Different names produce a destructive drop and addition. Simple replacements share one ALTER statement. PostgreSQL physical moves require manual review. Existing plugin and function calls keep their explicit rename behavior.
- **JSON Schema 0.3.0** adds `new JSONSchemaGenerator(config).generate(sql)` for direct SQL input with the same configuration as the parser and comparator.

- **Diff 0.2.0** shares analysis between risk assessment and SQL generation while retaining independent replay. Destructive changes now include possible rename explanations. On MySQL, changing a nullable integer to `NOT NULL` can replace stored nulls with zero outside strict mode. The risk level accounts for this behavior.

- **Types 0.2.0 and core 0.3.0** expand the AST with `Subquery` and PostgreSQL `SetExpression`. Exhaustive TypeScript switches need new branches. Scoped inference accepts table metadata. MySQL dependency lookup now matches column names case-insensitively.
- **Diff 0.2.0** ignores redundant expression grouping in more contexts, preserves meaningful precedence and emits PostgreSQL expression changes. MySQL and PostgreSQL report different physical work for virtual columns. MySQL changes preserve inline checks and use ALTER COLUMN for compatible default-only edits.
- **Core and diff** detect PostgreSQL virtual column index dependencies. Diff adds explicit PostgreSQL text conversions, sequences MySQL composite foreign key replacements, and refines InnoDB partition, comment and row format risk estimates.
- **JSON Schema 0.3.0** adds optional generated-column metadata and handles PostgreSQL symmetric range checks.

See the [upgrade guide](docs/migration-0.3.md) for a runnable example.

## MySQL 8.4 LTS

- Use `version: "8.4"` with the parser, JSON Schema generator, diff plugin and TypeScript contracts. The parser checks 8.4 types and function availability and models ignored inline references. Risk assessments account for the InnoDB row-version limit.
- Report reserved system column names for PostgreSQL and InnoDB. See [validation examples](docs/validation.md).
- Simplify the package guides with illustrated introductions and runnable examples.

## sql-ddl-kit-types 0.1.0

- Share configuration, syntax trees, expressions, schema models and plugin contracts in a declaration-only package.

## sql-ddl-kit-json-schema 0.2.0

- Register the optional `jsonSchema` plugin with core 0.2.0. The existing functional exports remain available. This version requires core ^0.2.0.

## sql-ddl-kit-diff 0.1.0

- Remove `lock_mode` from public risk results and TypeScript declarations. Use `table_locks` to check the expected impact on ordinary reads and writes.

- Generate standard DDL for forward and rollback statements. Risk reports the expected behavior of the default operation. Remove `online`, `mysqlAlgorithm` and `mysqlLock` from the preview API. JavaScript callers passing any of these options get an explicit error.

- Register the optional `diff` plugin and reuse models from the same instance when comparing schemas. Preserve supported PostgreSQL extended objects and MySQL arithmetic functions during preparation. Validation identifies unchecked object kinds.

- Return `identical` and keep `risk.level`. Move relevant warnings into each change’s risk reasons and remove the standalone warnings API.
- Add explicit PostgreSQL empty partition rebuild and view recreation options. Support additional MySQL LIKE and index definitions.
- Report MySQL `algorithm` and PostgreSQL `table_rewrite` separately in risk assessments.
- Return SQL, risk and rollback guidance together from `diffSchemas`.
- Return structured change nodes and export `RiskLevel`, `Algorithm` and `TableLocks`. Compare schemas independently of row checks. SQL previews include supported destructive changes and leave deployment policy to the caller.
- Combine data loss, lock behavior, scans and rebuilds in one risk assessment per change. Summarize the highest severity per plan.
- Compare MySQL and PostgreSQL schema histories and snapshots, review risks and preview dependency-ordered DDL.
- Inspect live catalogs and row compatibility through read-only query callbacks. Identify partial MySQL deployments by matching the approved statement sequence.
- Keep schema changes under the control of the caller’s deployment tool. The package does not execute migrations.

## sql-ddl-kit 0.2.0

- Reject invalid plugin hooks before registration and prevent schema caches from changing the source SQL or sharing models between instances.

- **Breaking TypeScript change**. New statement and ALTER action variants widen the parser output. Update exhaustive switches and recompile consumers. Use the new `DDLKit` class to configure parsing and validation once. Core re-exports shared types and retains its functional exports.
- Preserve MySQL ALGORITHM and LOCK clauses and PostgreSQL concurrent index options on DDL statements.
- Parse and replay MySQL spatial indexes and table option changes, including character set conversions.
- Represent PostgreSQL partition attachment and detachment and validate column compatibility when attaching a partition.

## sql-ddl-kit-json-schema 0.1.0 — 2026-12-17

- Generate Draft 2020-12 and Draft 7 schemas for reads, inserts and partial updates from MySQL and PostgreSQL DDL.
- Replay migrations, translate supported CHECK constraints and preserve exact numeric values with string serialization.
- Support nested relationships, JSON path hints, PostgreSQL domains and extension catalogs. Report unsupported conversions and bounded expansions through diagnostics.

The generator is a separate package. The core parser remains at 0.1.2.

## 0.1.2 — 2026-12-17

- Report missing expression operands at the offending token, including malformed CASE branches and trailing function commas.
- Reject misplaced or repeated MySQL generation clauses and diagnose generated columns combined with ON UPDATE.
- Preserve MySQL VISIBLE and INVISIBLE column attributes, including the SHOW CREATE guard, and accept trailing COLLATE on generated columns.
- Parse PostgreSQL identity sequence options and reject malformed integers, duplicate options, zero increments and invalid cache sizes.
- Check MySQL JSON array offsets and ranges, and PostgreSQL JSON path filter predicates and variable scope.

These checks can reject invalid input that earlier versions accepted. Quoted column names remain supported.

## 0.1.1 — 2026-12-17

- Shortened the npm quick start and added 14 guides for MySQL and PostgreSQL.
- Illustrated how a JSON path feeds a generated column and its index.
- Added a reproducible parser comparison and automated checks for examples, output, links and exports.
- No runtime or public API changes.

## 0.1.0 — 2026-12-17

The npm package is named `sql-ddl-kit`. The earlier GitHub-only preview used the name `ddlkit`. Change your import specifier to `sql-ddl-kit`. The runtime API is unchanged.

### Added

- MySQL and PostgreSQL DDL parsing, structured expressions, JSON paths and SQL generation.
- In-memory migration replay and dependency traversal across columns, generated expressions and indexes.
- Version-specific validation, type inference, collations and SQL mode handling.
- PostgreSQL catalog discovery and offline manifests for custom types and extensions.
- TypeScript declarations, ESM exports and the `ddl-pg-catalog` command.

See the [support matrix and limitations](packages/core/README.md#limits) before integrating the preview.
