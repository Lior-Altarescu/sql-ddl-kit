# Changelog

During the 0.x series, breaking API changes will be called out here and targeted at minor releases.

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
