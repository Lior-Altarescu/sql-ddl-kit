# SQL DDL Kit guides

Start with [your first table](getting-started.md) for an offline walkthrough. The JavaScript examples use Node.js 22+ and ES modules.

[Upgrade from 0.x and review 1.x compatibility](migration-1.md).

## Follow a schema change

1. [Inspect tables and keys](schema-builder.md) with [Core](../packages/core/README.md). Trace a [JSON field to its index](dependency-graph.md).
2. [Review a migration](schema-diff.md) with [Diff](../packages/diff/README.md). Check the generated SQL, lock risks and [live catalog](schema-diff.md#catalog-snapshots).
3. [Generate a row contract](row-schemas.md) with [JSON Schema](../packages/json-schema/README.md). Choose a representation for dates, binary values and exact numbers.
4. [Build a plugin](../packages/types/README.md) with the shared TypeScript types.

For a worked example across packages, follow [a change to a generated price column](migration-0.3.md). To run the full review locally, see the [offline review program](../examples/review.mjs).

## Read a schema

| Question | Guide |
| --- | --- |
| Where in the source did this column come from? | [Parse and regenerate SQL](parsing.md) |
| Which tables, keys and indexes exist? | [Inspect a schema](schema-builder.md) |
| What survives a series of changes? | [Replay migrations](migrations.md) |
| Which index depends on this field? | [Trace dependencies](dependency-graph.md) |

## Understand an expression

| Question | Guide |
| --- | --- |
| What is inside a generated column? | [Inspect expression trees](expressions.md) |
| Is a path literal, filtered or determined at runtime? | [Parse JSON paths](json-paths.md) |
| Can a conversion round or overflow? | [Infer types](type-inference.md) |
| Does the target allow this definition? | [Act on validation results](validation.md) |

## Match the deployment environment

- [MySQL](mysql.md) covers SQL modes, signedness, character sets and generated functions.
- [PostgreSQL](postgresql.md) covers relation lookup, domain values and search paths.
- [Extensions](extensions.md) covers pgvector, offline catalog discovery and custom type information.
- [Compatibility](compatibility.md) lists dialect versions, tested behavior and unsupported constructs.
- [Performance](performance.md) explains how to reproduce timings and measure memory.

## Reference

Use the [public API](../packages/core/API.md) for exported types and functions, the [dialect reference](dialect-reference.md) for detailed rules and the [verification report](../packages/core/VERIFICATION.md) for live database comparisons. For an API change, review the [compatibility policy](../packages/core/COMPATIBILITY.md).

## Upgrades and releases

[Shared model migration](migration-0.2.md) · [Core 0.3 migration](migration-0.3.md) · [Changelog](../CHANGELOG.md) · [Release process](../RELEASING.md)
