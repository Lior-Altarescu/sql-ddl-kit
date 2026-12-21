# Dialect reference

[All guides](README.md) · [API contracts](../packages/core/API.md) · [Compatibility](compatibility.md)

## PostgreSQL catalog resolution

The `postgres-catalog/v1` manifest records PostgreSQL 18 or 19 server settings,
compatible collations, extension versions and schemas, extension-owned types,
function overloads, operators and casts. PostgreSQL core signatures come from
the package's matching major version. Keep the package version pinned for
reproducible validation. Re-export after changing extensions, locales, role,
search path or server version. Discovery reads catalog metadata only. Review
object names and signatures before sharing a manifest.

### Domains and type modifiers

New exports include application domains and standalone scalar, enum and range
types in `types`. Extension-owned domains stay in their extension. Older v1
exports still load. Re-export to populate the new metadata. Domain defaults
and check expressions can contain business rules or sensitive literals.
Review them before sharing the file.

Use [`checkDomainValue`](postgresql.md) for scalar domain checks.

Pass a value already converted to the domain's base type. The evaluator
checks inherited nullability, integer bounds expressed as comparisons,
boolean combinations, equality, BETWEEN and simple string lengths. SQL
NULL satisfies a CHECK unless it evaluates to false. Unsupported expressions
return an inconclusive result when no known constraint fails. PostgreSQL
remains responsible for base type conversion, locale rules, regex checks
and executable functions. Inspect `domainExpressions` for type checks on
defaults and constraints declared in the migration.

The offline target uses visibility captured at export time. Qualified names
can access hidden types and functions from other schemas. Re-export for each
role or search path. Literal SET search_path statements affect relation replay.
Type and function visibility follow the exported catalog. Quoted identifiers
containing dots and dynamic changes to the search path have limited support.

Known pgvector, character, bit and numeric modifier handlers get bounds
automatically. For another handler, add positional rules to its manifest
type before calling `postgresTarget`, for example
`type.modifiers = [{ values: ["Point", "Line"] }, { min: 1, max: 9999 }]`.
Use `optional: true` for an optional trailing argument. An unrecognized
handler with arguments produces an `UNKNOWN_TYPE_MODIFIER` warning.

## Session settings

Inspect `columns` for effective types, signedness, character sets and collations.
Expression trees carry those attributes through nested operations. Set `sqlMode` to
a comma-separated string or array for the initial session. An empty string disables
the default modes. The target also accepts `collation`, `connectionCharacterSet`,
`connectionCollation` and `divPrecisionIncrement`. Literal changes to `sql_mode`,
`div_precision_increment` and `SET NAMES` apply to subsequent statements.

For PostgreSQL use `encoding`, `collation`, additional host `collations` and
`standardConformingStrings`. Literal changes to `standard_conforming_strings`
affect subsequent parsing. PostgreSQL has no MySQL-style unsigned declaration
or per-column character set.

## Type inference and conversion classifications

Pass SQL text or the AST from `parseExpression`. Supply column names as
resolved by the dialect, and parameter types in positional order. PostgreSQL
`$1` uses the first entry. MySQL `?` consumes entries from left to right.
A missing parameter type produces an unresolved warning. PostgreSQL string
literals start as `unknown` until context selects a type. SQL NULL has its
own `null` marker. These differ from an absent type on an unresolved node.

The result includes a source-spanned tree. Each child retains its original
type and may record `convertedTo`. Length, precision and scale appear where
the rules can derive them. Length measures characters for text and bytes for
binary results. PostgreSQL uses canonical names such as `integer` and
`character varying`. MySQL uses names such as `int` and `varchar`.

`validateSchema` runs the same inference over the replayed schema. See its
`expressions` array for generated columns, defaults, checks and index
expressions. See [the MySQL output](../packages/core/examples/inference.mysql.json) and
[the PostgreSQL output](../packages/core/examples/inference.postgresql.json).

| Conversion | Meaning |
| --- | --- |
| exact | Source and destination have the same base type |
| implicit | The server can coerce the expression automatically |
| assignment | An assignment conversion is available |
| explicit | The expression needs an explicit cast for this destination |
| incompatible | No supported conversion or a rejected literal |
| runtime | Acceptance of the value depends on its contents |
| unknown | The conversion could not be resolved |

Check `risks` separately from `valid`. A valid definition can fail when a row
is written. For example, MySQL accepts a generated integer derived from a
string column, but strict mode rejects a nonnumeric string. Other risks include
truncation, overflow and rounding. These flags describe possibilities.
They do not prove that any particular input will fail or fit.

The engine uses versioned PostgreSQL operator, cast and type catalogs plus
the function registry. MySQL uses promotion rules and sampled function
metadata. MySQL decimal division defaults to a precision increment of four. Precision propagation covers common arithmetic and selected
functions. Runtime coercions, locale-specific comparisons, arbitrary user-defined
types, some polymorphic overloads, special SQL syntax and data-dependent
casts still require server verification. No expression is evaluated locally.

## Diagnostics and registry evidence

Validation is opt-in. It checks the final schema after replaying the supplied
DDL. Syntax and schema replay failures still throw. A diagnostic includes
severity, code, context, table, optional column and function, and a source span.
An error sets `valid` to false. With warnings alone `valid` is null.
A true result means the implemented checks passed. `complete` indicates the
absence of unresolved warnings. Neither field guarantees successful deployment.

An undeclared PostgreSQL type produces `UNKNOWN_TYPE`. Include its definition
in the migration or supply a catalog for existing types. New manifests include
enum labels, so default values can be checked offline. Enum and array output
casts have additional immutability checks for generated expressions.

The validator walks nested function calls in generated columns, defaults,
checks, expression indexes and index predicates. It also checks generated
column references, including MySQL ordering, AUTO_INCREMENT and VECTOR
restrictions, and PostgreSQL virtual column restrictions. PostgreSQL overload
selection uses known argument types, implicit casts and catalog volatility.
For example, `to_tsvector(s)` is stable and the overload with an explicit
regconfig is immutable. An extension must be declared in the DDL or supplied
in the PostgreSQL target, e.g. `extensions: ["pgcrypto", "vector"]`.

### Registry scope and testing

`getFunctions(target)` returns a copy of the registry. Supply a function name
as the second argument to inspect its signatures. Extension entries are
included even when the extension is absent. The generated eligibility flag
describes the ordinary stored-column case. Other restrictions can apply.

| Server snapshot | Registry evidence |
| --- | --- |
| MySQL 8.4.13 | 436 names |
| MySQL 9.7.4 | 442 names |
| MySQL 26.7.0 | 441 names |
| MySQL 26.10.0 | 442 names |
| PostgreSQL 18.7 | 4,658 pg_proc entries |
| PostgreSQL 19.0 | 4,686 pg_proc entries |

MySQL names come from the built-in reference for
[8.4](https://dev.mysql.com/doc/refman/8.4/en/built-in-function-reference.html),
[9.7](https://dev.mysql.com/doc/refman/9.7/en/built-in-function-reference.html),
[26.7](https://dev.mysql.com/doc/refman/26.7/en/built-in-function-reference.html)
and [26.10](https://dev.mysql.com/doc/refman/26.10/en/built-in-function-reference.html),
server help tables and explicit aliases. Probes compile temporary generated
columns with zero through nine inputs. The validator derives arity patterns
from these probes. Longer variadic calls use extrapolated rules.
`sampleReturnType` is the type observed for a sample MySQL view, when available.
A disallowed name may also be a legacy name unavailable on that server.

PostgreSQL entries use [pg_proc](https://www.postgresql.org/docs/18/catalog-pg-proc.html)
and pg_cast on the test images with their available extensions installed.
There are also entries for SQL constructs such as COALESCE. The registry
records argument and result types, default counts via minimum arity,
variadic types, extension ownership, set results and volatility. The tests
compare metadata for every catalog signature. They execute representative
generated columns on disposable databases. They do not invoke every
administrative or internal routine.

Run `npm run test:semantic` with Docker to rebuild and compare the evidence
using the frozen name lists and isolated servers. No database is contacted
when the library is imported or used. Registry generation is test-only.
Use the test harness on disposable containers because it installs extensions
and creates database objects.

Limits include third-party or application-defined routines, search paths,
schema qualification of extensions, exact type coercions and polymorphism,
operator and cast volatility, value-dependent errors and special SQL grammar.
The registry covers more routines than the parser can express in DDL.
MySQL eligibility is inferred from generated-column tests, including for
the checks and expression indexes that share those restrictions. The
validator does not validate every intermediate migration state.

## Tested scope

| Server | Accepted types and aliases | Rejected declarations | Differential cases |
| --- | ---: | ---: | ---: |
| MySQL 8.4.13 | 88 | 15 | 151 |
| MySQL 9.7.4 | 90 | 13 | 153 |
| MySQL 26.7.0 | 90 | 13 | 153 |
| MySQL 26.10.0 | 90 | 13 | 153 |
| PostgreSQL 18.7 | 119 | 10 | 207 |
| PostgreSQL 19.0 | 121 | 10 | 209 |

Counts include repeated cases across versions. The suites overlap. The fixtures
are in [types.js](../packages/core/test/types.js), [migrations.js](../packages/core/test/migrations.js) and
[differential.js](../packages/core/test/differential.js). Docker image tags track patch releases.

- MySQL supports numeric, temporal, character, binary, JSON, geometry, VECTOR,
  ENUM and SET declarations, including common aliases, SRID, character sets and
  collations. PostgreSQL supports catalog types, interval fields, time zones,
  arrays, ranges, multiranges, qualified names and custom type modifiers.
- `DataType.builtIn` indicates recognition by the selected dialect. Omitted
  versions default to MySQL 26.10 or PostgreSQL 19. PostgreSQL 18 treats
  `oid8` and `regdatabase` as potential user-defined names. Use an exported catalog to supply installed extension metadata offline.
- The expression grammar handles literals, references, calls, groups, arithmetic,
  comparisons, Boolean operators, CASE, BETWEEN, IN, casts and array constructors.
- DDL includes table definitions, common column and constraint changes, renames,
  indexes on named columns, MySQL FULLTEXT indexes, PostgreSQL index methods
  and function expressions, truncation, simple schema and database statements,
  single-source views and PostgreSQL enum, domain and sequence declarations.

### Partitioning, keys and migrations

- MySQL supports HASH, KEY, LIST, RANGE, column-based and subpartitioned
  declarations. PostgreSQL supports RANGE, LIST and HASH parents, nested
  PARTITION OF declarations, default partitions and inherited columns.
  See [runnable examples](../packages/core/test/partitions.js) for both dialects.
- Index checks cover prefix lengths, composite key parts, nullable keys,
  foreign key compatibility and common storage limits. InnoDB checks assume
  the default page size. Physical placement, expression-index size estimates
  and extension-specific PostgreSQL operator families need server verification.
- [Migration examples](../packages/core/test/migrations-advanced.js) exercise MySQL CHANGE,
  FIRST and AFTER, index operations, PostgreSQL SET SCHEMA, NOT VALID,
  VALIDATE CONSTRAINT, DROP EXPRESSION, DROP IDENTITY and dependent drops.
  Validation uses the final model, so a transient error in an earlier
  statement can still require replay on the server.

## Limits

This is experimental. Parsing is not an authorization check or a guarantee
that a server will execute SQL. The parser accepts some invalid declarations
and rejects some valid SQL. Name resolution, SQL modes, extension semantics,
server-specific limits, operator precedence and implicit indexes have partial
coverage. Parameter values, sequence options and some modifiers retain raw
SQL. Only generate from trusted inputs and ASTs.

Stored programs, triggers, grants, general SELECT queries, complex views,
operator-class parameters and some ALTER variants remain unsupported.
Partition management with ALTER TABLE, multi-column or collated bound
comparisons, dynamic search paths and cross-schema type cascades have
limited coverage. Ownership, privileges, cross-dialect translation and
arbitrary edited-tree round trips are outside the tested scope.

## Migration fixtures

### Real application schemas and migration replay

Run `npm run test:real` with Docker, curl and network access. The test downloads
the [Quartz 2.5.0 schemas](https://github.com/quartz-scheduler/quartz/tree/05a497eaed11eb40b8b9a9f98783e30012a199d4/quartz/src/main/resources/org/quartz/impl/jdbcjobstore)
and selected [Mattermost 10.5.0 migrations](https://github.com/mattermost/mattermost/tree/58bd34fd34cbd7d3da777d627b6cffdf8a532930/server/channels/db/migrations)
at pinned commits. The [MySQL](../packages/core/test/real/mysql.json) and [PostgreSQL](../packages/core/test/real/postgres.json)
manifests pin each file by SHA-256. No connection to an existing database is needed.

Each fresh server runs the Quartz schema and 17 independent or related forward
migrations, then six selected rollbacks and their corresponding forward migrations.
These are selected migration chains, not a complete Mattermost installation.
The test runs upstream SQL in one schema and regenerated DDL in another.
At each stage it compares column metadata, defaults, primary keys, foreign keys
and secondary indexes. It independently checks model column order, type names,
nullability, character lengths, keys, index names and methods against the server.
Reapplication must restore the visible catalog, allowing gaps in PostgreSQL
physical column numbers after a drop.

The parser receives DDL only. The harness omits the terminal Quartz COMMIT
and reads executed MySQL prepared statements from the disposable server's
connection log. This distinction matters for
[Mattermost migration 103](https://github.com/mattermost/mattermost/blob/58bd34fd34cbd7d3da777d627b6cffdf8a532930/server/channels/db/migrations/mysql/000103_add_sentat_to_notifyadmin.down.sql).
Its rollback checks index metadata for an unindexed column and executes
`SELECT 1` on these fixtures. PostgreSQL drops that column.

PostgreSQL expression index entries have `name: null` and a typed `expression`.
Check the name before treating an index entry as a plain column.
MySQL inline indexes stay in table constraints. Schema replay also lists them
in `db.indexes` with `inline: true`. When generating tables and standalone indexes
together, filter out inline entries to avoid creating the same index twice.
Schema replay infers names for common unnamed indexes. The AST preserves omitted
names, using an empty name array for unnamed PostgreSQL CREATE INDEX.

## JSON expressions

Bind parameters are recognized in standalone expressions.
JSON Schema documents and JSON literals remain SQL literals. The database
evaluates paths, checks data and computes digests. PostgreSQL 18 and 19
reject indexes on virtual generated columns. The [PostgreSQL fixture](../packages/core/test/complex/path-postgresql.sql)
uses a stored digest from pgcrypto. The [MySQL fixture](../packages/core/test/complex/path-mysql.sql) and PostgreSQL fixture agree on the tested
ASCII string paths and absent keys. Engine-specific collation and JSON null
semantics can produce different results for other values.

### JSON paths and dependencies

Use `parseJsonPath('$.files[0]."a.b"', { dialect: "mysql" })` for a standalone
path. The segments are Root, Property("files"), ArrayIndex(0), Property("a.b").
A dot inside a quoted key stays part of the key. Other supported steps include
object and array wildcards, recursive descent and offsets from `last`.

In SQL, look for `jsonPaths` on the operator or function that accesses JSON.
The original SQL operands remain available for generation. Chained operators
each carry their own step. For example, PostgreSQL `j -> 'items' -> 0` has a
Property on the inner operator and an ArrayIndex on the outer one. In
`j #>> '{items,0}'`, the last step is KeyOrIndex because the container can
be an object or an array. PostgreSQL text array literals, ARRAY constructors,
string-led JSONB subscripts and common JSON extraction and mutation calls
are recognized. Numeric subscripts alone can also denote SQL arrays.

Both dialects support inclusive ranges such as `$.nums[1 to last - 1]`.
PostgreSQL also supports multiple selections, computed subscripts, variables,
methods, predicates, regular expressions and arithmetic. Filters have a
`predicate` tree. Top-level arithmetic and predicate expressions use
`path.expression` with an empty `segments` array. Each Access inside that
tree has its own segments. MySQL handles filtering and arithmetic in SQL,
for example `IF(JSON_EXTRACT(j,'$.nums[1]') > 3, 1, 0)`.

`dynamicPaths` identifies zero-based SQL argument positions. For binary
operators the right operand is argument 1. Variadic paths can span several
arguments via `count`. Supply the evaluated SQL path, key, or key array to
`resolveJsonPath`. The parser does not run SQL, evaluate filters or interpolate
user input. The graph links both the JSON document and the path-building
expression to a DynamicJsonPath node. Unsupported literal syntax stays
available as SQL without a path annotation. Standalone parsing throws
SyntaxError for unsupported constructs. The server validates function
signatures, path semantics and generated-column eligibility.

The graph describes the final schema after migration replay. Edges point
from input to consumer. Both traversal helpers return each reachable node
once in breadth-first order. Use an array such as `["public", "documents"]`
for a qualified table. IDs are local to one schema build. Each path access
and function call has its own node, even when the names match. The graph
tracks column references in generated expressions, defaults, update
expressions, checks, keys, indexes, predicates and simple views over tables.
It does not resolve external objects or model every server cascade rule.
JSON serialization includes the nodes and edges.

See the [MySQL graph](../packages/core/examples/documents.dependencies.json) and
[PostgreSQL graph](../packages/core/examples/documents.postgresql.dependencies.json).
Run `npm run test:paths` with Docker to compare parsed paths with server
results and verify generated values, index membership and column drops.

### Generated function coverage

Ordinary calls retain their names, arguments and nested dependencies.
The special form `EXTRACT(YEAR FROM d)` keeps the field separate from the
column reference. See the [MySQL example](../packages/core/examples/advanced.mysql.json),
[PostgreSQL example](../packages/core/examples/advanced.postgresql.json) and
[server tests](../packages/core/test/paths/advanced.js).

The following results apply to stored generated columns on the tested
MySQL 8.4, 9.7, 26.7, 26.10 and PostgreSQL 18, 19 servers.

| Expression family | MySQL | PostgreSQL |
| --- | --- | --- |
| SHA-2 | SHA2 with 224, 256, 384, 512 | sha224, sha256, sha384, sha512 on bytea |
| MD5 | Rejected | Accepted |
| SHA-1 | SHA and SHA1 rejected | pgcrypto digest accepted |
| CONCAT with text inputs | Accepted | Rejected as non-immutable |
| CHAR_LENGTH, GREATEST, NULLIF, EXTRACT, REVERSE, POWER | Accepted | Accepted |
| RAND or random | Rejected | Rejected |

These are server test results. Parsing a function call alone does not
establish permission to use it in a particular generated column.

### PostgreSQL extensions

Use `getExtensionTypes({ dialect: "postgresql" })` to inspect bundled types.
Add project-specific metadata through `plugins`. Enable the extension with
`CREATE EXTENSION` in the migration or `extensions` for an existing installation.

The [PostgresPlugin interface](../packages/core/src/dialects/settings.ts) also accepts a schema,
positional type modifiers, binary operators and cast rules. Registration stays
local to the target. The application must supply accurate signatures and
install the extension on the server. Domain checks and plugin code run there.

Use `{ dialect: "postgresql", extensions: ["vector"] }` for an existing pgvector
installation. A CREATE EXTENSION statement also enables recognition within
the current parse. The parser records the extension and checks declared vector,
halfvec and sparsevec dimensions. Without that context, these remain potential
custom types. Index method and operator class support is syntactic. The server
checks compatibility, index size limits and option values. The library does
not install extensions, connect to a database or interpret procedural SQL.

Run `npm run test:complex` with Docker and curl. It executes the JSON fixtures,
compares SHA-256 results with Node, verifies updates and index access with
explicit planner hints, and checks MySQL SHOW CREATE TABLE output. It compares
17 pinned [Temporal visibility files per dialect](https://github.com/temporalio/temporal/tree/6ceffa187201bf8deb31bd19c4d3ab9ac6b40425/schema)
through v1.13, including generated columns, multi-valued indexes and GIN
operator classes. Temporal's PostgreSQL setup block and helper function run
verbatim before replay. The test also runs the first L2 example from four
[pgvector 1.0.0 regression scripts](https://github.com/pgvector/pgvector/tree/5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc/test/sql)
on PostgreSQL 18 and 19 using pgvector Docker images. Input files are pinned by
commit and SHA-256. Image tags may move between patch releases.
