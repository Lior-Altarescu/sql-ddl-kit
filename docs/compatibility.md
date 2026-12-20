# Choose a supported target

SQL DDL Kit analyzes table DDL and selected migrations. Pin the package version and target version together when comparing results over time. Omitting the target version selects the last entry in its row.

| Dialect | Version strings | Examples of modeled behavior |
| --- | --- | --- |
| [MySQL](mysql.md) | `8.4`, `9.7`, `26.7`, `26.10` | JSON extraction, signedness, character sets, SQL modes, inline indexes and generated columns |
| [PostgreSQL](postgresql.md) | `18`, `19` | Arrays, ranges, domains, expression indexes, catalog types and extension metadata |

A PostgreSQL name that the selected release does not recognize as built in can be a user-defined type. Check `DataType.builtIn` and provide a [catalog manifest](extensions.md) when resolving installed types.

## What the checks establish

| Operation | Evidence | Remaining check |
| --- | --- | --- |
| Parse | The grammar produced an AST | Verify object names and allowed contexts |
| Generate | The AST can be rendered for the same dialect | Compare server metadata after replay |
| Replay | Supported statements produced a final schema | Test each deployment stage on representative data |
| Validate | Implemented rules checked the final model | Inspect warnings, implicit conversions and server-specific constraints |

The [verification report](../packages/core/VERIFICATION.md) records the exact server snapshots and test counts. The database suites compare selected real migrations, generated expressions and catalog metadata. The [partition fixtures](../packages/core/test/partitions.js) cover MySQL HASH, KEY, LIST and RANGE and PostgreSQL partition parents and children. Code coverage measures executed library paths. It cannot establish full grammar coverage.

## Limits

- General queries, triggers, stored programs, grants and complex views are outside the parser's scope. For other use cases, see the [parser comparison](comparison.md).
- Some ALTER variants, partition-bound comparisons, dynamic search paths and cross-schema cascades are incomplete. Check physical index sizes, storage options and extension operator classes on a matching server.
- The analyzer does not model privileges, lock duration, production row contents or every runtime cast. Successful analysis cannot authorize SQL or guarantee deployment safety.
- SQL generation targets the input dialect. Cross-dialect translation, automatic migration generation and arbitrary AST edits are outside the tested contract.

[All guides](README.md) · [Public API compatibility](../packages/core/COMPATIBILITY.md) · [Security](../SECURITY.md)
