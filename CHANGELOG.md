# Changelog

During the 0.x series, breaking API changes will be called out here and targeted at minor releases.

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
