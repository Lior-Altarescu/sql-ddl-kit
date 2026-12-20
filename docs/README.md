![SQL DDL Kit logo](assets/mark.svg)

# SQL DDL Kit guides

Start with [your first table](getting-started.md), or pick the question you need to answer. Each JavaScript example runs independently with Node.js 22+ and the ESM package installed. Commands for the test suites assume a source checkout.

[Upgrade to core 0.3 and review a generated-column change](migration-0.3.md)

[Upgrade from 0.1.x to the shared model](migration-0.2.md)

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

[Compare four SQL libraries](comparison.md) on six fixed inputs. See which tools preserve expression structure and which handle general queries.


For a side-by-side look at the same DDL in four libraries, see the [parser comparison](comparison.md). Use the [public API](../packages/core/API.md) for exported types and functions, the [dialect reference](dialect-reference.md) for detailed rules and the [verification report](../packages/core/VERIFICATION.md) for live database comparisons. For an API change, review the [compatibility policy](../packages/core/COMPATIBILITY.md).
