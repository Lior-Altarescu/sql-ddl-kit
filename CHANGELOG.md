# Changelog

## Unreleased

The first planned npm release is 0.1.0. During the 0.x series, breaking API changes will be called out here and targeted at minor releases.

### Added

- MySQL and PostgreSQL DDL parsing, structured expressions, JSON paths and SQL generation.
- In-memory migration replay and dependency traversal across columns, generated expressions and indexes.
- Version-specific validation, type inference, collations and SQL mode handling.
- PostgreSQL catalog discovery and offline manifests for custom types and extensions.
- TypeScript declarations, ESM exports and the `ddl-pg-catalog` command.

See the [support matrix and limitations](packages/core/README.md#limits) before integrating the preview.
