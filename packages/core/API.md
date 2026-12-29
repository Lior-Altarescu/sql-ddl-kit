# Public API

Use named ESM imports from `sql-ddl-kit`. The package root exports the runtime API and TypeScript types. Internal files under `dist/` can change between releases.

## Configured instances

`DDLKit` takes a `DatabaseConfig` and freezes a private copy. Use `MySQLConfig` or `PostgreSQLConfig` for a dialect-specific type. Existing `Target`, `MysqlTarget` and `PostgresTarget` types still work.

```js
import { DDLKit } from "sql-ddl-kit";
const kit = new DDLKit({ dialect: "mysql", version: "9.7" });
const model = kit.buildSchema("CREATE TABLE books(id INT PRIMARY KEY);");
console.log(kit.validate(model).valid);
// => true
```

Use `kit.parse(sql)` for statements, `kit.generate(statements)` to render them, and `kit.buildSchema(sql)` for the resulting schema. Instance models are frozen and associated with the original SQL via a weak reference. Pass the same model to validation and registered plugins. Other instances and standalone models require the original SQL. The standalone builder continues to return mutable models.

Chain `kit.use(plugin)` and retain its return value for TypeScript inference. Each plugin adds methods to that instance. Duplicate plugin names, reserved methods and method collisions throw. Plugins run in your process and must be trusted. A plugin implements `DDLKitPlugin` and receives `context.config`, `context.schema(input)` and `context.source(model)`.

Register the diff plugin before building models to preserve its supported routines, grants, policies, views and other extended definitions. Inspect `schema.objects` for their identities and SQL. Treat models and source SQL as sensitive. Literal seed values are redacted from object descriptions, while trusted plugins can access the original input.

A plugin may implement `plugin.prepareSchema(sql, config)` to supply a relational model and extended definitions. Adapters run in registration order. Returning `undefined` delegates to the next adapter, and the built-in builder handles unclaimed input. Invalid claimed syntax must throw. Use a fresh model for every input. The original SQL is associated with the model only for its owning instance.

The validator checks the relational projection. When additional definitions remain unchecked, `complete` is false, `unvalidatedObjects` lists their kinds and `valid` is null unless a confirmed error makes it false. This does not establish procedural correctness or allow a role to execute the SQL. JSON Schema describes rows and includes inherited columns for supported PostgreSQL inheritance. Diff planning reuses prepared definitions and still independently verifies generated structural SQL.

## Upgrading to 0.2.0

The return type of `parse` includes new `Statement` and `AlterAction` variants. Check exhaustive switches over statements and `AlterTable` actions, then recompile TypeScript consumers. Existing runtime exports remain available.

## Trace an indexed JSON value

```js
import { buildSchema, validateSchema } from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" };
const sql = `CREATE TABLE editions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  attributes JSON NOT NULL,
  edition_code CHAR(64) GENERATED ALWAYS AS (
    SHA2(LOWER(attributes ->> '$.format'), 256)
  ) VIRTUAL,
  INDEX idx_edition_code (edition_code)
)`;

const result = validateSchema(sql, mysql);
if (result.valid === true) {
  const graph = buildSchema(sql, mysql).dependencyGraph;
  const source = graph.column("editions", "attributes");
  if (source) console.log(graph.dependentsOf(source.id).map(node => node.name));
  // ["$.format", "LOWER", "SHA2", "edition_code", "idx_edition_code"]
} else {
  console.error(result.diagnostics);
}
```

## Choose a database config

Pass a `DatabaseConfig` to the constructor or to individual functions. Pin the version for reproducible results. Omitting it selects the last version in the relevant row.

| Type | Dialect | Versions |
| --- | --- | --- |
| `MySQLConfig` | `"mysql"` | `"8.4"`, `"9.7"`, `"26.7"`, `"26.10"` |
| `PostgreSQLConfig` | `"postgresql"` | `"18"`, `"19"` |

In TypeScript, use `const pg = { dialect: "postgresql", version: "19" } satisfies PostgreSQLConfig` with `import type { PostgreSQLConfig } from "sql-ddl-kit"`. See `MysqlSettings` and `PostgresSettings` for dialect options.

The SQL lexer accepts optional nonnegative safe integers `maxInputLength` (UTF-16 code units including comments) and `maxTokens` (SQL tokens across the input). SQL defaults to 16,777,216 UTF-16 code units and 1,000,000 tokens. Standalone JSON paths default to 1,048,576 code units and 524,288 tokens. Raise the limits explicitly for larger trusted inputs. These bounds do not cap memory or elapsed time.

SQL expressions have a depth limit of 150, including chains of binary and
postfix operators. JSON path expressions have a depth limit of 100. Flat path
segments do not consume nesting depth. Calls to `parseJsonPath` bypass the SQL
lexer, so apply a separate length limit to standalone paths from untrusted
sources. For hard CPU and memory limits, isolate parsing in a worker process.

PostgreSQL `ALTER TABLE ONLY` sets `AlterTable.only` to `true`. The field is
absent when the modifier is omitted. Replay skips propagation to partitions
for these statements. Check individual operations against PostgreSQL because
some changes must apply to every partition.

### Expression changes in 0.3.0

The expression union includes `Subquery` and the ALTER action union includes PostgreSQL `SetExpression`. Update exhaustive switches. The latter stores the column name, source expression and parsed tree. Schema replay replaces the expression of an existing generated column and preserves its storage mode. `inferExpression` accepts `tables` as a map from table names to column type maps, alongside `columns` for the outer scope.

### Table changes in 0.2.0

Check the optional properties on `AlterTable` as well as its `actions` array. A statement containing only a table option or partition change has no column actions.

| Dialect | SQL | AST |
| --- | --- | --- |
| MySQL | `ALTER TABLE books ADD v INT, ALGORITHM=INSTANT, LOCK=DEFAULT` | `algorithm: "INSTANT"`, `lock: "DEFAULT"` |
| MySQL | `CREATE INDEX ix ON books(v) ALGORITHM=INPLACE LOCK=NONE` | `algorithm: "INPLACE"`, `lock: "NONE"` |
| PostgreSQL | `CREATE INDEX CONCURRENTLY ix ON books(v)` | `concurrently: true` |
| MySQL | `ALTER TABLE books DEFAULT CHARSET=utf8mb4, MODIFY COLUMN body TEXT` | `options.CHARSET` and a column action |
| MySQL | `ALTER TABLE books PARTITION BY HASH(id) PARTITIONS 2` | `partitionBy` with the partition definition |
| MySQL | `ALTER TABLE books REMOVE PARTITIONING` | `partitionBy: null` |
| MySQL | `CREATE SPATIAL INDEX geo ON locations(point_col)` | `CreateIndex.spatial: true` |
| PostgreSQL | `ALTER TABLE sales_history ATTACH PARTITION sales_history_archive DEFAULT` | `partitionLink.child` and a bound |
| PostgreSQL | `ALTER TABLE sales_history DETACH PARTITION sales_history_archive` | `partitionLink.bound: null` |

MySQL `ALTER TABLE` actions and table options, `CREATE INDEX` and `DROP INDEX` retain explicit `ALGORITHM` and `LOCK` clauses in uppercase. Omitted controls remain absent. PostgreSQL `CREATE INDEX` and `DROP INDEX` retain `CONCURRENTLY`. Use `parse` to inspect these requests. `generate` reproduces them, while `buildSchema` excludes them from the resulting index definitions. Actual algorithm eligibility and locking depend on the table, engine and server version.

An absent `partitionBy` leaves the table's partitioning unchanged. PostgreSQL replay handles leaf attachments conservatively. It checks column identity and type declarations but cannot inspect existing rows, validate every inherited constraint or resolve arbitrary equivalent type aliases. Verify the migration on a disposable server with representative data before deployment.

## Parse and replay migrations

| Function | Result |
| --- | --- |
| `tokenize(sql, config)` | `Token[]` with original text and source spans |
| `parse(sql, config)` | `Statement[]` in input order. Narrow each statement by `kind`. |
| `parseExpression(sql, config)` | A standalone `Expression` tree |
| `parseJsonPath(raw, config)` | A dialect-specific `JsonPath` with parsed segments |
| `resolveJsonPath(spec, value, config)` | A `JsonPath` from a `DynamicJsonPath` and a supplied string, number or string array |
| `generate(statements, config)` | Formatted SQL. Original whitespace and comments may change. |
| `buildSchema(sql, config)` | A `Schema` after replaying supported statements from an empty schema |

Use `schema.getTable("editions")` or `schema.getTable(["public", "editions"])` for a qualified name. Both table and graph column lookups can return `undefined`. Check table constraints for inline indexes as well as `schema.indexes` for separate index statements.

Each `DependencyGraph` edge points from a dependency to its consumer. `dependenciesOf(id)` and `dependentsOf(id)` follow transitive links. IDs are local to one graph. Rebuild the schema to recover lookup methods after serializing results to JSON.

## Interpret validation results

`validateSchema(sql, config)` returns a `ValidationResult` with columns, inferred expressions and diagnostics. `inferExpression(input, config, options?)` accepts SQL or an expression tree and returns an `InferenceResult` with the typed tree, inferred type, risks and any destination conversion. Use `options.columns` to map names to SQL types, `parameters` for ordered parameter types and `destination` for the target SQL type.

| `valid` | Meaning |
| --- | --- |
| `true` | Analysis produced no errors or warnings. |
| `false` | At least one error was found. |
| `null` | Warnings remain without a confirmed error. |

`complete` means there are no warnings. It can be true for invalid SQL. Check `valid === true` to require a clean analysis. Static checks cannot guarantee server acceptance, especially for runtime values or extension behavior.

Invalid SQL syntax or an exceeded lexer limit can throw `SqlSyntaxError`. Its `position` uses a zero-based UTF-16 offset and one-based line and column. Span ends are exclusive. Unsupported targets can throw `RangeError`. Schema replay can throw an error for conflicts such as a duplicate table before semantic diagnostics are available. Branch on diagnostic codes and severity instead of message text.

## Inspect catalogs and extensions

- `getFunctions(config, name?)` lists registered function signatures, optionally filtered by name.
- `getCollations(config)` returns `MysqlCollation[]` or `PostgresCollation[]`. Discovered PostgreSQL entries can include schema, visibility and determinism.
- `getExtensionTypes(pg)` returns `RegisteredExtensionType[]` for the PostgreSQL config.
- `postgresTarget(manifest)` validates a decoded catalog and builds an offline PostgreSQL config.
- `checkDomainValue(domain, value)` checks a scalar or null against supported domain constraints. Inspect `violations` and `unresolved` when `valid` is false or null.

`discoverPostgresCatalog(client)` runs `postgresCatalogSQL` using a supplied `PostgresCatalogClient`. Its async `query(sql)` must return a first row with a `manifest` field containing an object or JSON string. The caller owns the connection.

```js
import { discoverPostgresCatalog, postgresTarget } from "sql-ddl-kit";

export async function capture(client) {
  const manifest = await discoverPostgresCatalog(client);
  return JSON.stringify(manifest);
}

export function loadOffline(json) {
  return postgresTarget(JSON.parse(json));
}
```

Store the versioned `PostgresManifest` (`postgres-catalog/v1`) privately if object names or constraint literals are sensitive. Refresh it when extensions, visibility or database settings change. `postgresTarget` validates the decoded manifest and returns a config usable offline.
