# Public API

Use named ESM imports from `sql-ddl-kit`. The package root exports the runtime API and TypeScript types. Internal files under `dist/` can change between releases.

## Trace an indexed JSON value

```js
import { buildSchema, validateSchema } from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" };
const sql = `CREATE TABLE editions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  metadata JSON NOT NULL,
  edition_code CHAR(64) GENERATED ALWAYS AS (
    SHA2(LOWER(metadata ->> '$.path'), 256)
  ) VIRTUAL,
  INDEX idx_edition_code (edition_code)
)`;

const result = validateSchema(sql, mysql);
if (result.valid === true) {
  const graph = buildSchema(sql, mysql).dependencyGraph;
  const source = graph.column("editions", "metadata");
  if (source) console.log(graph.dependentsOf(source.id).map(node => node.name));
  // ["$.path", "LOWER", "SHA2", "edition_code", "idx_edition_code"]
} else {
  console.error(result.diagnostics);
}
```

## Choose a target

Pass a `Target` to each parser call. Pin the version for reproducible results. Omitting it selects the last version in the relevant row.

| Type | Dialect | Versions |
| --- | --- | --- |
| `MysqlTarget` | `"mysql"` | `"9.7"`, `"26.7"`, `"26.10"` |
| `PostgresTarget` | `"postgresql"` | `"18"`, `"19"` |

In TypeScript, use `const pg = { dialect: "postgresql", version: "19" } satisfies PostgresTarget` with `import type { PostgresTarget } from "sql-ddl-kit"`. See `MysqlSettings` and `PostgresSettings` for dialect options.

The SQL lexer accepts optional nonnegative safe integers `maxInputLength` (UTF-16 code units including comments) and `maxTokens` (SQL tokens across the input). Both default to unlimited. These bounds do not cap memory or elapsed time.

SQL expressions have a depth limit of 150, including chains of binary and
postfix operators. JSON path expressions have a depth limit of 100. Flat path
segments do not consume nesting depth. Calls to `parseJsonPath` bypass the SQL
lexer, so apply a separate length limit to standalone paths from untrusted
sources. For hard CPU and memory limits, isolate parsing in a worker process.

PostgreSQL `ALTER TABLE ONLY` sets `AlterTable.only` to `true`. The field is
absent when the modifier is omitted. Replay skips propagation to partitions
for these statements. Check individual operations against PostgreSQL because
some changes must apply to every partition.

## Parse and replay migrations

| Function | Result |
| --- | --- |
| `tokenize(sql, target)` | `Token[]` with original text and source spans |
| `parse(sql, target)` | `Statement[]` in input order. Narrow each statement by `kind`. |
| `parseExpression(sql, target)` | A standalone `Expression` tree |
| `parseJsonPath(raw, target)` | A dialect-specific `JsonPath` with parsed segments |
| `resolveJsonPath(spec, value, target)` | A `JsonPath` from a `DynamicJsonPath` and a supplied string, number or string array |
| `generate(statements, target)` | Formatted SQL. Original whitespace and comments may change. |
| `buildSchema(sql, target)` | A `Schema` after replaying supported statements from an empty schema |

Use `schema.getTable("editions")` or `schema.getTable(["public", "editions"])` for a qualified name. Both table and graph column lookups can return `undefined`. Check table constraints for inline indexes as well as `schema.indexes` for separate index statements.

Each `DependencyGraph` edge points from a dependency to its consumer. `dependenciesOf(id)` and `dependentsOf(id)` follow transitive links. IDs are local to one graph. Rebuild the schema to recover lookup methods after serializing results to JSON.

## Interpret validation results

`validateSchema(sql, target)` returns a `ValidationResult` with columns, inferred expressions and diagnostics. `inferExpression(input, target, options?)` accepts SQL or an expression tree and returns an `InferenceResult` with the typed tree, inferred type, risks and any destination conversion. Use `options.columns` to map names to SQL types, `parameters` for ordered parameter types and `destination` for the target SQL type.

| `valid` | Meaning |
| --- | --- |
| `true` | Analysis produced no errors or warnings. |
| `false` | At least one error was found. |
| `null` | Warnings remain without a confirmed error. |

`complete` means there are no warnings. It can be true for invalid SQL. Check `valid === true` to require a clean analysis. Static checks cannot guarantee server acceptance, especially for runtime values or extension behavior.

Invalid SQL syntax or an exceeded lexer limit can throw `SqlSyntaxError`. Its `position` uses a zero-based UTF-16 offset and one-based line and column. Span ends are exclusive. Unsupported targets can throw `RangeError`. Schema replay can throw an error for conflicts such as a duplicate table before semantic diagnostics are available. Branch on diagnostic codes and severity instead of message text.

## Inspect catalogs and extensions

- `getFunctions(target, name?)` lists registered function signatures, optionally filtered by name.
- `getCollations(target)` returns `MysqlCollation[]` or `PostgresCollation[]`. Discovered PostgreSQL entries can include schema, visibility and determinism.
- `getExtensionTypes(pg)` returns `RegisteredExtensionType[]` for the PostgreSQL target.
- `postgresTarget(manifest)` validates a decoded catalog and builds an offline PostgreSQL target.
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

Store the versioned `PostgresManifest` (`postgres-catalog/v1`) privately if object names or constraint literals are sensitive. Refresh it when extensions, visibility or database settings change. `postgresTarget` validates the decoded manifest and returns a target usable offline.
