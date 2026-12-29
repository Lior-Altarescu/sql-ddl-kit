# Schema migration guide

[Install the diff package](../packages/diff/README.md) and run each JavaScript block as its own ES module. Examples that use core also need `sql-ddl-kit`. Live catalog helpers require your own database client. Run repository scripts from a built checkout.

[Quick start](#compare-two-definitions) · [Risk levels](#how-risk-is-assessed) · [Rename example](#review-a-possible-rename) · [Limits](#comparison-limits)

## Compare two definitions

```js
import { SchemaDiff } from "sql-ddl-kit-diff";

const current = "CREATE TABLE authors(id INT PRIMARY KEY, email VARCHAR(80));";
const desired = "CREATE TABLE authors(id INT PRIMARY KEY, email_address VARCHAR(80));";

const diff = new SchemaDiff({ dialect: "postgresql", version: "18" });
const result = diff.compare(current, desired);

console.log(result.sql);
```

```sql
ALTER TABLE "authors" DROP COLUMN "email", ADD COLUMN "email_address" VARCHAR(80);
```

**This example discards the stored addresses.** The comparator matches columns by name in both dialects. Identical types, positions and index names cannot establish a rename. The result has `risk.level: "critical"`, separate drop and add entries, and `rollbackSQL: null`. For a confirmed rename, see [the explicit API](#review-a-possible-rename).

Simple replacements share one ALTER statement. Check the entire preview when dependent objects require separate steps. SQL is validated by structural replay. Existing rows can still prevent adding a required column.

| Change | MySQL | PostgreSQL |
| --- | --- | --- |
| A column gets a different name | Drop and add | Drop and add |
| A column keeps its name and moves | MODIFY with FIRST or AFTER | Physical reordering requires manual review |
| A column keeps its name and changes type | MODIFY | ALTER COLUMN TYPE for supported conversions |
| Both definitions match | `identical: true` | `identical: true` |

MySQL can combine a same-name type change and move in one MODIFY with `changes: ["type", "position"]`. PostgreSQL adds new columns at the end. When the requested order cannot be achieved in place, `identical: false` and empty SQL indicate a blocked preview. Dropped PostgreSQL columns still count toward the 1,600-column limit, so repeated replacements can exhaust a table's available slots.

For MySQL 8.4 LTS, set `{ dialect: "mysql", version: "8.4" }`. Include the storage engine when you know it so the planner can assess the expected table work.

<details>
<summary>Already using DDLKit? Register the plugin to reuse prepared models</summary>

## Register the diff plugin

Install `sql-ddl-kit` alongside `sql-ddl-kit-diff`. Import `diff` from this package and call `new DDLKit(config).use(diff)`. Register the plugin before building models. Pass raw SQL, snapshots or models from that instance to `kit.diff(current, desired, options)`.

The plugin and `diffSchemas()` retain their explicit rename behavior. Use these APIs when you need manual mappings or a PostgreSQL transaction wrapper.

</details>

## MySQL snapshot comparisons

MySQL omits `KEY_BLOCK_SIZE` from `SHOW CREATE TABLE` after a reset. A target snapshot that omits this option resets an existing nonzero setting with `KEY_BLOCK_SIZE=0`. A source snapshot without the option already satisfies an explicit zero. For partial SQL, request the reset explicitly with `KEY_BLOCK_SIZE=0`. Omitting a previously set nonzero value in partial target SQL requires review.

Appending partitions to an unchanged simple LIST definition uses `ADD PARTITION`. Changes to existing partitions, partition keys, or more complex layouts retain full repartitioning.

When only partition names differ, the corresponding entry in `risk.changes` has `partitionNamesOnly: true`. The plan still includes repartitioning, which may rebuild the table. Inspect this flag before scheduling the change.

## MySQL migration review

Version 0.3.0 adds structured plans, review-only encoding conversions and optional ALTER grouping. Version 0.3.1 improves comparisons against MySQL `SHOW CREATE TABLE`. Use core 0.3.2 or later in the 0.3 series.

Pass options as the fourth argument to `diffSchemas(current, desired, config, options)` or the third argument to `kit.diff(current, desired, options)`. These options default to false.

- `mysqlTableDefaults` accepts verified defaults such as `{ engine: "InnoDB", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" }`. For raw desired DDL, a matching engine may be omitted. Database encoding defaults apply only when both charset and collation are omitted. By default, unknown or differing resets still require review.
- `mysqlCharsetDefaultCollations` accepts a verified mapping such as `{ utf8mb4: "utf8mb4_0900_ai_ci", latin1: "latin1_swedish_ci" }`. Use the server's defaults for each explicit character set, which can differ from the database collation. The planner checks each pairing against its collation catalog. A known explicit collation also identifies its charset.
- `mysqlAutoIncrement` controls the next ID in raw DDL for existing tables. Omission preserves the observed counter. Explicit increases are planned and decreases require review. Use `"increaseOnly"` to treat a requested seed as a floor, `"ignore"` to ignore all counter differences or `"requireReview"` to stop on any difference. Supply fresh `SHOW CREATE TABLE` output for counter comparisons. Portable snapshots omit counters. These settings leave the column attribute and new table seeds intact.
- `mysqlOmittedTableOptions` controls missing options on existing tables in raw MySQL requests. Choose `"preserve"` to keep current values, `"requireReview"` to reject omissions without a verified match, or `"resetToDefaults"` to request verified engine and encoding defaults, clear comments and reset row format and key block size. Unsupported resets and unsafe conversions still require review. Leave this option unset to keep the existing comparison policy. Explicit table settings and desired catalog snapshots retain their own meaning.
- `ignoreColumnOrder` skips physical moves. Added, removed and changed columns still appear in the plan. Check consumers that depend on positional inserts or `SELECT *`.
- `mysqlAlterIndexes` emits secondary index changes as ALTER TABLE clauses. Visibility-only changes always use ALTER INDEX. Primary key replacements retain per-column prefixes. The duplicate-key preflight groups prefixed values by their indexed length.
- `combineCompatibleAlters` groups adjacent plain column additions on one table, including nullable columns that MySQL renders with `DEFAULT NULL`. It also combines partition removal, primary key replacement and a column drop when the planner emits that sequence for one table. It leaves other operations separate.
- `structuredStatements` adds statement details and risk dimensions for MySQL table migrations. It compares intermediate schemas when needed, so large plans can take longer to generate.
- `reviewOnly` returns SQL marked `reviewOnly: true` for human review. It permits supported utf8mb4 to utf8mb3 conversions and encoding changes involving generated columns. The former carry critical risk because four-byte characters cannot be represented. Check existing data, generated expressions, dependent indexes and server SQL mode before approval. Unsupported conversions, non-strict sessions, foreign keys, partitions and simultaneous structural edits on the converting table can still block rendering.

Never feed review SQL directly into an automated deployment. Risk levels estimate operational effects and do not establish Skeema approval or data safety. Removing an explicit ROW_FORMAT restores the server default. Equivalent column character sets inferred from known collations and table defaults produce no migration.

### Compare a MySQL table with its original DDL

Use `SHOW CREATE TABLE` as the source. Supply verified database settings for omitted options and per-charset defaults for explicit character sets. Pass external parent definitions through `referenceSchema` when the migration covers only the child table. The planner validates these references without scheduling changes to the parent.

The comparison treats quoted MySQL numeric defaults as exact decimal digits on numeric columns. String defaults and expression defaults remain distinct. CHECK comparisons account for MySQL's generated check names and implicit `_utf8mb4` literals under compatible connection settings. For unnamed unique keys, each existing matching index satisfies one request. Explicit index names, column order, prefixes, direction, visibility and expressions remain significant.

### Read statement risk independently of severity

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const current = "CREATE TABLE audit(id INT) ENGINE=InnoDB ROW_FORMAT=COMPRESSED;";
const desired = "CREATE TABLE audit(id INT, new_column INT NOT NULL) ENGINE=InnoDB ROW_FORMAT=COMPRESSED;";
const result = diffSchemas(current, desired, { dialect: "mysql", version: "8.4" }, {
  structuredStatements: true,
  combineCompatibleAlters: true,
});
const [statement] = result.statements;
console.log(JSON.stringify(statement.risk, null, 2));
```

```json
{
  "level": "high",
  "dataLoss": false,
  "requiresManualReview": false,
  "requiresTableRebuild": true,
  "requiresExclusiveLock": false,
  "algorithm": "INPLACE"
}
```

Each entry carries its own `sql`, `changes`, `risk` and `reviewOnly` flag. Keep the original order and the review flag when queuing statements. A semicolon inside a literal stays in its statement. Identical schemas return an empty array.

- `dataLoss` flags potential loss or replacement of stored values. A false value still allows failures such as duplicate keys or missing backfills. Run `runPreflight` against current rows and investigate unsupported checks.
- `requiresManualReview` flags possible data loss, corrective nullability statements or an explicit review-only plan. A false value grants no execution permission.
- `requiresTableRebuild` and `requiresExclusiveLock` estimate rebuilds and blocked reads during the main operation. A null value means uncertain. Metadata locks may still delay an operation. Check `table_locks` on individual changes for blocked writes.
- `algorithm` reports a common estimate. Mixed or unknown algorithms return null. Combined statements may force a more expensive algorithm.

Catch `MigrationReviewError` from `sql-ddl-kit-diff` and inspect `code`, `reason`, `table` and `reviewAvailable`. The codes `MYSQL_CHARSET_DOWNGRADE` and `MYSQL_ENCODING_ATTRIBUTES` allow another planning attempt with `reviewOnly: true`. Other blockers may still prevent rendering. `MANUAL_REVIEW_REQUIRED` has no review retry. Keep the full review plan out of automatic execution, including unrelated statements. After a partial failure, read the live schema again and plan the remaining changes.

### Compare MySQL planning with Skeema

From `packages/diff`, point `SKEEMA_BIN` at a Linux Skeema Community executable matching the Docker image architecture. The comparison uses an isolated MySQL container and makes no connection to your database.

```sh
npm run build
SKEEMA_BIN=/path/to/skeema ROUNDS=5 DIFF_SUITES=skeema-live bash test/live.sh mysql:8.4
```

The JSON report records each planner’s median time after one warm-up, ALTER counts, Skeema’s unsafe decision and the library’s review and data-loss flags. The test uses eleven synthetic single-table cases. It applies ordinary library plans to empty tables and checks for an empty second diff with both planners. Review-only SQL is never applied.

The in-process timer includes parsing and offline replay. The Skeema timer includes CLI startup, database access, temporary workspace operations and any retry to render unsafe SQL. Both timers exclude fixture setup, Docker transport and verification. These measurements do not predict end-to-end application latency or establish approval-policy equivalence.

In a local run with MySQL 8.4.13 and Skeema Community 1.14.2, both planners produced the same number of ALTER statements in all 11 cases. Both reported empty diffs after replay in the 10 cases eligible for verification. The utf8mb4 to utf8mb3 downgrade stayed review-only.

Two cases illustrate why the review flags matter. Skeema allowed both changes without `--allow-unsafe`. The library requested review for both.

- Changing a nullable column to `NOT NULL` can replace existing NULLs with implicit defaults if strict mode is disabled. Check the session SQL mode and run preflight against existing rows.
- Changing a stored generated expression can recompute existing values. Verify the results on representative rows before approval.

## Add an auto-increment column and its key together

MySQL requires an `AUTO_INCREMENT` column to have a supporting key. Adding them separately can fail with error 1075. The comparator now groups these changes into one statement.

```js
import { SchemaDiff } from "sql-ddl-kit-diff";

const current = "CREATE TABLE authors(id INT, email VARCHAR(80));";
const desired = "CREATE TABLE authors(id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(80));";

const diff = new SchemaDiff({ dialect: "mysql", version: "8.4" });
console.log(diff.compare(current, desired).sql);
```

```sql
ALTER TABLE `authors` MODIFY COLUMN `id` INT AUTO_INCREMENT, ADD PRIMARY KEY (`id`);
```

Review existing IDs for duplicates, nulls and zero values before applying this change. A single statement can still rebuild the table.

- **PostgreSQL** recognizes equivalent identity options such as `INCREMENT 2` and `INCREMENT BY 2`. Changing the sequence cache preserves the next ID.
- **Expression comparisons** ignore redundant grouping in functional indexes and CHECK constraints while preserving changes that affect the result.
- **Risk estimates** account for MySQL string length prefixes and PostgreSQL numeric and temporal precision changes.
- **Large schemas** skip redundant comparisons of unchanged tables. The public API is unchanged.

## Changing a generated column

When a PostgreSQL generated column keeps its type and storage mode, the planner can emit `SET EXPRESSION AS`. A stored formula change rewrites the table. A virtual formula change updates metadata. Both require an exclusive table lock. The equivalent MySQL InnoDB change uses `MODIFY COLUMN` and can copy the table even for a virtual column. Inspect [a pricing example](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/migration-0.3.md) before deploying.

## Read a plan

| Field | What to check |
| --- | --- |
| `identical` | Equivalent schemas produce empty SQL and a null risk level. |
| `sql` | Review the dependency order and standard DDL before deploying. |
| `risk.level` | Highest severity across the changes, including data loss and operational cost. |
| `risk.changes` | Inspect the affected object, reasons, expected `table_locks` and dialect-specific work. |
| `rollbackSQL` | If null, read `rollbackReason`. Reversing a definition cannot recover lost rows. |

In TypeScript, `SchemaDiff` in type position still describes the result. Use `InstanceType<typeof SchemaDiff>` for the configured comparator. Input models use the shared `Schema` declaration from core or [sql-ddl-kit-types](https://www.npmjs.com/package/sql-ddl-kit-types).

## How risk is assessed

Read `result.risk.level` first. It combines possible data loss with the cost of changing the table. Even a metadata-only drop can destroy data. Inspect `result.risk.changes` to see which operations drive the rating.

| Level | Example |
|---|---|
| low | Add a nullable column eligible for an instant InnoDB change |
| medium | Build a regular InnoDB secondary index while writes continue |
| high | Copy a table while blocking writes, or reject incompatible rows |
| critical | Remove stored values, truncate them or silently round them |

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const before = "CREATE TABLE docs (id INT PRIMARY KEY, title VARCHAR(255)) ENGINE=InnoDB;";
const after = before.replace("255", "50");
const config = { dialect: "mysql", version: "8.4", sqlMode: ["STRICT_TRANS_TABLES"] };
console.log(JSON.stringify(diffSchemas(before, after, config).risk.changes[0]));
```

```json
{
  "object": "column", "table": ["docs"], "kind": "alter", "name": ["title"],
  "level": "high",
  "reasons": ["VARCHAR narrows from 255 to 50. Strict mode rejects incompatible values. A table copy blocks writes and needs temporary storage."],
  "algorithm": "COPY",
  "table_locks": "writes_blocked"
}
```

With `sqlMode: []`, oversized values can be truncated. The same change becomes critical. Omitting the mode also calls for conservative review. For PostgreSQL timestamp conversions, supply the session `timeZone` in the planning options. A conversion that avoids a rewrite in UTC may require one elsewhere.

- For `compare()`, `kit.diff()` and `diffSchemas()`, compare `result.risk.level` with `RiskLevel.CRITICAL`. Each entry in `result.risk.changes` has its own `level` and `reasons`. The lower-level `planMigration()` API exposes `summary.risk` and `changes[i].risk.level`.
- MySQL reports `algorithm` as `INSTANT`, `INPLACE`, `COPY` or `null`. An in-place operation can still rebuild storage.
- PostgreSQL reports `table_rewrite` as `true` when existing rows must be written to new table storage, `false` when the table avoids a rewrite, or `null` when the available facts cannot determine it. A scan or index build can still be expensive. PostgreSQL chooses the physical operation internally. There is no `ALGORITHM=REWRITE` option. Standard `CREATE INDEX` holds a `SHARE` lock. Reads continue and writes wait until the transaction ends.
- Comparisons without a dialect omit both fields.
- `table_locks` describes the expected effect on ordinary reads and writes during the main phase. Even an instant change can wait for a metadata lock. This field does not predict conflicts with other DDL or how long a lock will last.

| TableLocks value | SELECT | INSERT, UPDATE, DELETE |
|---|---|---|
| `none` | Available | Available |
| `writes_blocked` | Available | Blocked |
| `reads_and_writes_blocked` | Blocked | Blocked |
| `null` | Unresolved or inapplicable | Unresolved or inapplicable |

Call `kit.diff(source, desired)` to generate ordinary DDL. The planner leaves algorithm and locking clauses out of the SQL and reports the expected database behavior in `risk.changes`. The rollback uses the same policy. Historical execution clauses in the input do not become instructions for new SQL.

For example, on a permanent InnoDB table an ordinary secondary index normally uses `INPLACE` and allows reads and writes. On PostgreSQL the same index blocks writes. If the MySQL engine is absent from the DDL, the planner leaves the physical prediction unresolved. Even with an explicit engine, offline inputs cannot prove the current row-version count, physical limits or lock wait time. See [MySQL online DDL](https://dev.mysql.com/doc/refman/9.7/en/innodb-online-ddl-operations.html) and [PostgreSQL index creation](https://www.postgresql.org/docs/18/sql-createindex.html).

<details>
<summary>PostgreSQL · Review a migration and check for identical schemas</summary>

## PostgreSQL • Review a migration

`diffSchemas(source, desired, config)` returns a single object. Check `identical` for schema equivalence. When it is false, read `sql` for dependency-ordered commands and `risk.level` for the highest severity. Each entry in `risk.changes` explains its own risks in `reasons`. The planner replays structural changes offline. PostgreSQL catalog lookups, procedural blocks and opaque object bodies require server verification. No database connection is needed. The output may include destructive statements. Review the SQL before applying it.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const source = "CREATE TABLE docs (id INT PRIMARY KEY);";
const desired = source + `
  ALTER TABLE docs ADD COLUMN flag INT;
  CREATE INDEX by_flag ON docs(flag);
`;

console.log(diffSchemas(source, desired, {
  dialect: "postgresql", version: "19"
}).sql);
```

```sql
ALTER TABLE "docs" ADD COLUMN "flag" INT;
CREATE INDEX "by_flag" ON "docs" ("flag");
```

`rollbackSQL` contains the inverse when supported. Otherwise it is null and `rollbackReason` explains why. A failed comparison or unsupported SQL rendering throws. Use `planMigration` to inspect structural differences when rendering fails.

### Identical schemas

Equivalent definitions can have different SQL formatting. Both dialects return the same empty plan when no supported differences remain. Unsupported comparisons throw.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const result = diffSchemas(
  "CREATE TABLE docs (id INT PRIMARY KEY);",
  "create table docs(id int primary key)",
  { dialect: "mysql", version: "8.4" }
);
console.log(JSON.stringify(result));
```

```json
{
  "identical": true,
  "sql": "",
  "risk": { "level": null, "changes": [] },
  "rollbackSQL": ""
}
```

### PostgreSQL safeguards

PostgreSQL resolves unnamed primary, unique and foreign keys under an exclusive table lock. The generated `DO` block requires PL/pgSQL and exactly one matching catalog entry. For unnamed checks it also requires the database `TEMP` privilege. It creates an empty temporary table to compare server-normalized expressions and aborts on ambiguity or a temporary name collision. Send the complete block to the server. Splitting it at semicolons will break it.

Changing partition layout, generated columns or column order can require a new table. By default the planner refuses destructive rebuilds. For disposable empty tables, pass `{ transaction: true, rebuildEmptyTables: [["public", "events"]] }` as the fourth argument and include every existing partition by name. The generated PostgreSQL transaction locks the tables, disables row filtering for the check and aborts on existing rows or unexpected children. It requires permission to see all rows and run PL/pgSQL. The replacement can lose grants, triggers, object identity and owned sequence state. It carries critical risk and has no automatic rollback.

For an inserted middle column, `{ transaction: true, reorderNullColumns: [{ table: ["events"], columns: ["note"] }] }` can recreate explicitly selected trailing columns on a plain table. The columns must be unchanged and unconstrained. The generated transaction locks the table and aborts if any selected value is non-null. Recreating columns loses their comments, grants and identity.

When the source dump contains simple literal seed rows, `ignoreSourceInserts: true` filters PostgreSQL source-side INSERT INTO ... VALUES statements during comparison. It never runs those statements. Expressions, queries and target-side inserts remain unsupported. Compare the result against a populated database before deployment.

PostgreSQL support includes direct table grants to named roles, logged and unlogged transitions, deferrable keys and a trailing single-column `EXCLUDE USING gist (column WITH &&)` constraint. New inheritance trees support one unqualified parent per child and one level of inheritance. Replacing an existing tree requires explicit selection and empty tables.

For supported view replacements, `{ transaction: true, recreateViews: [["public", "event_summary"]] }` allows the planner to drop and recreate the named view. Review grants and dependencies before applying it.

Use `{transaction:true}` for PostgreSQL SERIAL conversions between supported integer widths or from SERIAL to text. An occupied sequence name or values outside the destination range can block the conversion. Adding the sequence locks the table and starts above its maximum value. Removing it verifies ownership and the default, then drops the sequence with RESTRICT. The previous counter is lost. Incompatible conversions require manual review.

When adding an identity to an existing PostgreSQL column, ensure existing values are non-null and choose a sequence start that avoids collisions. Changing sequence options preserves its current counter.

</details>

<details>
<summary>MySQL · Check a narrowing change and handle a possible rename</summary>

## MySQL • Inspect a changed column

Use `compareTables` to reuse two models built with the same database config.

```js
import { buildSchema } from "sql-ddl-kit";
import { compareTables } from "sql-ddl-kit-diff";

const config = { dialect: "mysql", version: "8.4" };
const model = size => buildSchema(
  `CREATE TABLE docs (id INT PRIMARY KEY, title VARCHAR(${size}));`,
  config
);
const [change] = compareTables(model(120), model(60), config);
console.log(JSON.stringify({
  column: change.name,
  from: change.before.dataType.arguments,
  to: change.after.dataType.arguments
}));
```

```json
{"column":["title"],"from":["120"],"to":["60"]}
```

The new definition allows shorter titles. Check existing values before applying the change. The diff engine has no connection to your data.

## Review a possible rename

Only use a rename mapping when you know both names refer to the same data. The two-input comparator never guesses. The following example uses `diffSchemas()` to compare the default behavior with an explicit rename. [Run the two-input example on local files](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/examples/review.mjs).

```js
import { planMigration, diffSchemas } from "sql-ddl-kit-diff";

const config = { dialect: "postgresql", version: "19" };
const before = "CREATE TABLE docs(id INT PRIMARY KEY, title VARCHAR(80));";
const after = "CREATE TABLE docs(id INT PRIMARY KEY, label VARCHAR(80));";
const plan = planMigration(before, after, config);
console.log(plan.summary.risk); // critical
console.table(plan.changes.map(({ kind, risk }) => ({ kind, level: risk.level, reasons: risk.reasons })));
console.table(plan.suggestions);

// Only supply a mapping after confirming intent.
const renames = [{ object: "column", table: ["docs"], from: "title", to: "label" }];
console.log(diffSchemas(before, after, config, { renames }).sql);
```

```sql
ALTER TABLE "docs" RENAME COLUMN "title" TO "label";
```

For a table rename, use `{ object: "table", from: ["public", "docs"], to: ["public", "editions"] }`. Column mappings use the original table name. Mappings must be one-to-one within a namespace. Occupied destinations, chains and swaps require a separate migration.

</details>

<details>
<summary>Session settings, change fields and SQL previews</summary>

### Use session settings during comparison

The diff uses the supplied schema, dialect, version and session settings. It never queries rows or chooses a deployment policy. If the SQL mode is absent, the planner accounts for possible truncation. Without a known engine it withholds unverified physical details.

Use an explicit version and pass a callback that returns rows on **the same connection** as the intended DDL. The following helper reads the current MySQL SQL mode or PostgreSQL time zone. It rejects mismatched versions. Session settings take precedence over the supplied mode.

```js
import { planMigration, readRiskContext } from "sql-ddl-kit-diff";

export async function review(before, after, config, query) {
  const session = await readRiskContext(config, query);
  return planMigration(before, after, session.target, session.options);
}
```

For existing MySQL tables, use `introspectSchema` or provide DDL with the actual engine and character set. Current database defaults cannot establish those facts for an older table. Even with complete inputs, some physical details depend on server eligibility checks. Explicit algorithm and lock clauses constrain the SQL to fail if the server cannot meet them.

## Reading a change

| Field | Meaning |
|---|---|
| `kind` | `add`, `drop`, `alter` or `rename` |
| `object` | `table`, `column`, `index`, `constraint`, `option`, `columnOrder` or `partition` |
| `table` | Identifier components, such as `["sales", "books"]` |
| `name` | Column or index identifier, when applicable |
| `risk` | Combined severity, reasons and physical behavior for this change. |
| `before`, `after` | Structural snapshots with source positions removed. Additions omit `before` and drops omit `after`. |

`compareTables` returns dependency-ordered `AssessedChange[]`. Supply the config to `compareTables` to normalize aliases and implicit defaults. Without it, comparison uses the original models. An empty list means the supported structures match. Use `diffSchemas` to render SQL for review.

## Preview DDL between two schemas

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const before = "CREATE TABLE docs(id INT PRIMARY KEY);";
const after = `
  CREATE TABLE docs(id INT PRIMARY KEY, flag INT);
  CREATE INDEX by_flag ON docs(flag);
`;
console.log(diffSchemas(before, after, { dialect: "postgresql", version: "19" }).sql);
```

```sql
ALTER TABLE "docs" ADD COLUMN "flag" INT;
CREATE INDEX "by_flag" ON "docs" ("flag");
```

MySQL rejects MariaDB temporal definitions and UCA 14.0 collations. The diff refuses to discard history or substitute a collation. For `CREATE TABLE LIKE`, provide referenced tables in both inputs.

For a partial schema, pass parent DDL or a schema snapshot as `referenceSchema`. The planner uses it only to resolve foreign keys to tables outside both inputs. It never schedules changes to those external tables. Missing parents or referenced columns still require manual review. MySQL plans also check foreign key types, integer signedness and effective string collations. A mismatch raises `MigrationReviewError`. A child-only snapshot can use the same option. Include the referenced primary or unique key in the parent definition. Verify that the external definitions match the deployed database.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const plan = diffSchemas(
  "CREATE TABLE t(id INT PRIMARY KEY, c INT);",
  "CREATE TABLE t(id INT PRIMARY KEY, c INT, FOREIGN KEY(c) REFERENCES p(id));",
  { dialect: "mysql", version: "8.4" },
  { referenceSchema: "CREATE TABLE p(id INT PRIMARY KEY);" },
);
```

For MySQL, use `{ dialect: "mysql", version: "8.4" }`. Read `result.sql` for the commands. It replays generated SQL in memory and throws if supported differences remain. Inspect the risk on each change for lock behavior, algorithm and possible data loss.

**Preview can include destructive SQL.** The library does not approve or execute statements. Apply your own policy to the returned changes. Unsupported operations, ambiguous dependencies and failed replay checks still stop rendering.

**Review every statement before use.** Drops can destroy data, including when a rename appears as a drop and an addition. Offline replay cannot check existing rows, server permissions, locking or external dependencies. Catalog readers, risk context, preflight and impact checks use a caller-provided query function.

</details>

<details>
<summary>Operational impact and data preflight</summary>

## Assess operational impact

Building an index on a busy books table deserves a different review from the same operation on an empty table. `assessImpact` combines the offline plan with one read-only catalog query for the affected existing tables, including referenced parents. It never counts user rows. Supply a dedicated client that returns an array of rows.

```js
import { assessImpact } from "sql-ddl-kit-diff";

const before = "CREATE TABLE books(id INT PRIMARY KEY, book_id INT);";
const after = before + "CREATE INDEX by_shelf ON books(book_id);";

export async function reviewBooks(pgClient) {
  const report = await assessImpact(before, after,
    { dialect: "postgresql", version: "19" },
    {
      schema: "public",
      query: async sql => (await pgClient.query(sql)).rows,
      largeRows: 500_000,
      largeBytes: 1_073_741_824
    });
  return report;
}
```

For MySQL, pass the database name as `schema`, a MySQL config and a query adapter such as `async sql => (await mysql.query(sql))[0]`. Specify the connected server version. The default thresholds are one million rows and one GiB of current table and index storage. They are inclusive and configurable.

| Report status | Review decision |
|---|---|
| `unknown` | At least one footprint cannot be classified. Check visibility, statistics and partitioning. |
| `elevated` | At least one table reaches either configured threshold. Review lock and storage requirements. |
| `review` | No threshold triggered. Read the risk reasons before proceeding. |

Table records expose `estimatedRows` and `totalBytes` as decimal strings or `null`. Statistics can lag behind writes. PostgreSQL parent-only statistics can omit partitions, so the analyzer reports those footprints as unknown. These numbers describe existing storage and estimated population. They cannot predict migration runtime, free space or lock duration. Use preflight for exact violation counts.

## Public API

| Task | Entry points | TypeScript result |
|---|---|---|
| Inspect changes | `compareTables`, `planMigration` | `AssessedChange[]`, `MigrationPlan` |
| Read session settings | `readRiskContext` | `{ target, options }` |
| Review risk | `assessRisk`, `suggestRenames`, `assessImpact` | `RiskAssessment`, `RenameSuggestion[]`, `ImpactReport` |
| Review SQL | `diffSchemas`, `columnOrderQuery` | `SchemaDiff`, `string` |
| Capture definitions | `introspectSchema`, `readSnapshot` | `SchemaSnapshot`, `string` |
| Check existing rows | `planPreflight`, `runPreflight` | Query plan, `PreflightReport` |
| Inspect interrupted MySQL deployments | `inspectMysqlProgress` | `MysqlProgress` |

Import from the package root. The local tarball test installs both packages offline, checks a strict TypeScript consumer and reruns the regression suite against the installed files.

## Check existing rows before a migration

`diffSchemas` compares definitions, so repairing data leaves its output unchanged. Run `runPreflight` separately when row compatibility matters. A count can scan a whole table and requires data privileges. A server may reject incompatible rows, round decimals or silently truncate values. Preflight can report violations before the DDL runs.

A change from `VARCHAR(255)` to `VARCHAR(50)` can lose customer names. Use `planPreflight` offline to inspect the queries. Use `runPreflight` to execute only the count queries through your own read-only connection. Both accept DDL or catalog snapshots.

```js
import { planPreflight, runPreflight } from "sql-ddl-kit-diff";

const before = "CREATE TABLE authors(name VARCHAR(255));";
const after = "CREATE TABLE authors(name VARCHAR(50) NOT NULL);";

export async function reviewAuthors(config, query) {
  const plan = planPreflight(before, after, config);
  console.log(plan.checks.map(check => check.sql));
  const report = await runPreflight(before, after, config, query);
  if (report.status !== "pass") throw new Error("Stop for data review");
  return report;
}

// Pass a dedicated client already in a read-only transaction.
// PostgreSQL: await reviewAuthors({dialect:"postgresql", version:"18"}, async sql => (await pg.query(sql)).rows);
// MySQL: await reviewAuthors({dialect:"mysql", version:"9.7"}, async sql => (await mysql.query(sql))[0]);
```

PostgreSQL receives two independent queries.

```sql
SELECT COUNT(*) AS incompatible_rows FROM "authors" WHERE "name" IS NULL;
SELECT COUNT(*) AS incompatible_rows FROM "authors" WHERE CHAR_LENGTH("name") > 50;
```

| Status | Meaning |
|---|---|
| `blocked` | At least one query found incompatible rows. Inspect `checks` and any remaining `unsupported` changes. |
| `unknown` | No positive count, but at least one change needs manual review. |
| `pass` | No incompatible rows found for the modeled changes. Some changes, including safe widening, require no query. |

Each result contains the table, optional object name, kind, SQL and exact decimal string count. Checks can overlap. Duplicate checks count all participants in a collision. Counts must come from a single result row as an exact integer, bigint or digit string. Query errors and invalid results reject the call. No DDL runs and no migration safety gates are relaxed.

- Check character and binary lengths, integer bounds and signedness, decimal bounds and rounding, new NOT NULL requirements and missing backfills.
- Detect duplicate ordinary unique and primary keys, NULL primary keys and missing parents for explicit foreign keys. Composite keys follow the engine's default NULL semantics.
- Evaluate simple CHECK predicates using quoted column references, numeric literals, comparisons, NULL tests and boolean combinations. PostgreSQL validation of previously unvalidated constraints checks old rows.
- Count rows or populated values before drops. Destructive changes still require manual review even if empty.
- Expect manual review for unsupported casts, function calls, partial or expression indexes and keys affected by simultaneous column changes. The checker never executes raw CHECK text.

**Connection requirements.** Use trusted schema definitions and a read-only account with full visibility into the source rows. Confirm the active database and search path, especially for unqualified snapshots. Row-level security can hide violations. Use a consistent snapshot and set a statement timeout. Counts can scan whole tables and duplicate checks can sort large inputs. Recheck under your deployment's write controls because concurrent writes can invalidate an earlier pass. The report describes the modeled final schema and cannot assess intermediate migration steps or guarantee DDL success.

Run `npm run test:preflight -w sql-ddl-kit-diff` to reproduce the [Docker tests](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/diff/test/preflight-live.js).

## Reconciling an interrupted MySQL deployment

Keep the original snapshot, desired SQL and exact approved standard deployment SQL. After stopping competing changes, capture a fresh snapshot from the verified writer.

```js
import { inspectMysqlProgress } from "sql-ddl-kit-diff";

export function reconcile(before, after, observed, config, approvedSQL) {
  return inspectMysqlProgress(before, after, observed, config, { approvedSQL });
}
```

Supply the same rename options used for the original SQL. A result of `{ status: "partial", matchedStatements: 1, totalStatements: 2 }` means the catalog matches only the first statement. Other statuses are `initial`, `complete` and `diverged` (no unique match). A schema match cannot establish statement history or row preservation. Verify data, resolve the original failure and review a fresh plan. Never replay the original batch blindly.

</details>

<details>
<summary>Example · Index a shelf and a JSON document path</summary>

## Deploy a shelf-aware document lookup

Suppose 500 authors upload a file named `/Reports/Q1`. Your existing generated column hashes the lowercase JSON path. An index on the hash alone can match all 500 authors. The application already filters by shelf and verifies the normalized path. Add an index that can narrow the lookup using both keys.

Run `npm run example:editions -w sql-ddl-kit-diff` from the repository root. The [complete example](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/diff/examples/editions.js) uses MySQL JSON and SHA2 or PostgreSQL JSONB and pgcrypto. Both baseline tables already have a shelf ID.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

export function planLookup(before, config) {
  const after = before + "\nCREATE INDEX idx_book_edition ON editions(book_id, edition_code);";
  return diffSchemas(before, after, config);
}
```

The generated forward statements are alternatives for the two engines.

```sql
-- MySQL
CREATE INDEX `idx_book_edition` ON `editions` (`book_id`, `edition_code`);
-- PostgreSQL
CREATE INDEX "idx_book_edition" ON "editions" ("book_id", "edition_code");
```

The [Docker test](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/diff/test/index-live.js) seeds 502 rows. The hash matches 500 rows and the shelf plus hash matches one. EXPLAIN selected the composite index on the tested versions. The lookup returned the same document before and after deployment and rollback. The test measures plan selection, not latency.

**Lock checks.** The Docker test holds a conflicting lock and verifies a timeout. On PostgreSQL, a second session checks the granted lock in `pg_locks`, reads the table and attempts a write. On MySQL, the test checks InnoDB index build stages and storage identity. Neither timing nor successful completion is guaranteed on a busy production system.

Online mode accepts one ordinary non-unique index addition. Review `sql` before execution. Use `rollbackSQL` only after a successful deployment and a drift check. Automatic inverses cover unconditional index additions and explicit renames in separate plans. MySQL may discard an implicit foreign key index when a covering index is added. In that case the planner withholds rollback SQL because dropping the new index could leave the key unsupported. Other plans can return `null` with a `rollbackReason`. Dropped data cannot be recovered from a schema diff.

</details>

<details>
<summary>Extended definitions</summary>

### Inspect extended definitions

```js
import { DDLKit } from "sql-ddl-kit";
import { diff } from "sql-ddl-kit-diff";

const kit = new DDLKit({ dialect: "postgresql", version: "18" }).use(diff);
const ddl = "CREATE TABLE docs(id INT PRIMARY KEY);";
const current = kit.buildSchema(ddl);
const desired = kit.buildSchema(ddl + " GRANT SELECT ON TABLE docs TO reader;");
const plan = kit.diff(current, desired);
console.log(JSON.stringify({
  objects: desired.objects.map(o => o.object),
  identical: plan.identical,
  unchecked: kit.validate(desired).unvalidatedObjects
}));
```

```json
{"objects":["privilege"],"identical":false,"unchecked":["privilege"]}
```

`schema.objects` is optional. Extended definitions are frozen with the table model. PostgreSQL inheritance exposes inherited columns to row consumers while preserving the declared column list for DDL generation. Literal seed rows expose a redacted description and row count. The source still requires `ignoreSourceInserts: true` to compare. Destination inserts are rejected. MySQL definer functions still require a matching `mysqlDefiner` in the comparison options. Stored object definitions and the original input may contain sensitive SQL.

</details>

<details>
<summary>Supported SQL, dialect options and limits</summary>

## What the planner can render

| Change | MySQL | PostgreSQL |
|---|---|---|
| Column definition | `MODIFY COLUMN`, including `FIRST` and `AFTER` | Ordered type, default and nullability changes, identity additions, changes and removals, selected SERIAL transitions and stored expression removals |
| Constraints | Named checks, keys and foreign keys | Named and selected unnamed constraints, deferrability and validation changes |
| Cyclic references | Defer foreign keys until both tables exist | Defer foreign keys until both tables exist |
| Indexes | Regular, FULLTEXT and standalone SPATIAL | Expression, partial and covering indexes, explicit NULL ordering, GIN, GiST, BRIN, HNSW with pgvector |
| Table settings | Selected table options and repartitioning | Partition creation and supported inherited changes |
| Other objects | Database and simple view creation | Schemas, enum additions, domains, extensions, sequences, views and selected stored objects |

Removing a cycle requires known foreign key names. The renderer stops on ambiguous dependencies, retained implicit MySQL foreign key indexes, unsupported PostgreSQL expression changes and ambiguous encoding conversions.

Selected MySQL conversions to utf8mb4 require strict mode and explicit column definitions. Check uniqueness and text widths on representative data. PostgreSQL leaf partition bounds can change under the same parent with `diffSchemas` and `{ transaction: true }`. It wraps detach and attach in a transaction. Rows stay in place and incompatible bounds cause attachment to fail.

Both dialects support ordered removal of simple dependent views and selected predicate replacements. PostgreSQL also supports selected removals of unreferenced types and unowned sequences. Review dependencies outside the input before applying any drop.

### Dialect options and limits

- PostgreSQL `epochUnit` accepts `"seconds"` or `"milliseconds"` for BIGINT to TIMESTAMP. The conversion uses UTC. The planner refuses to infer a time unit.
- Use `transaction: true` for supported SERIAL transitions. The planner locks the table and checks sequence ownership. Inspect dependencies and live sequence state. Sequence option changes use ALTER SEQUENCE without restarting the counter.
- Additive PostgreSQL enum changes preserve the existing type. Commit the new values before running commands that use them. Changes to a partition key or conversion between ordinary and partitioned tables require a separate migration strategy.
- PostgreSQL routines, views, materialized views, triggers, policies and replica identity have partial support in `diffSchemas`. Supply trusted declarative SQL. The planner preserves routine bodies and cannot verify arbitrary procedural logic, permissions or external dependencies. A matching catalog does not prove runtime behavior. The lower-level planner and snapshot reader support a narrower grammar.
- MySQL `mysqlDefiner` must match both the literal user and host to preview a DEFINER function. Support is limited to a single added deterministic function with two INT parameters and one arithmetic RETURN using addition, subtraction or multiplication. Existing CREATE TABLE definitions must be unchanged. The driver receives one server statement. DELIMITER is a client directive. Review the privileges of the definer and all callers before deployment.

</details>

<details>
<summary>Snapshots and drift detection</summary>

## Catalog snapshots

Use a dedicated read-only connection with complete metadata visibility and a target version matching the server. The driver adapter returns an array of rows. These examples assume existing clients from `pg` and `mysql2/promise`.

```js
import { introspectSchema, diffSchemas, planMigration } from "sql-ddl-kit-diff";

export async function capturePostgres(client) {
  const config = { dialect: "postgresql", version: "19" };
  return introspectSchema(async sql => (await client.query(sql)).rows, config, "public");
}

export async function captureMySQL(connection) {
  const config = { dialect: "mysql", version: "8.4" };
  return introspectSchema(async sql => (await connection.query(sql))[0], config, "books");
}

export function review(savedJSON, current, desiredSQL, config) {
  const baseline = JSON.parse(savedJSON);
  const drift = diffSchemas(baseline, current, config);
  return { drift, plan: planMigration(current, desiredSQL, config) };
}
```

Serialize the result with `JSON.stringify`. Both inputs to `diffSchemas` and `planMigration` accept SQL or snapshots. Snapshots express one namespace with unqualified object names. Compare snapshots from the same dialect and version. A live server can materialize implicit names, storage options and default values that were absent from handwritten SQL. Inspect these differences before assuming drift.

Snapshots support simple nested views and PostgreSQL declarative partition trees. Unsupported security settings and cross-schema dependencies can prevent capture. PostgreSQL uses a single catalog query. MySQL captures twice and rejects a changed inventory or definition. Use a quiet database and verify metadata privileges. Neither method proves that the account can see every object. Snapshots contain DDL, including potentially sensitive defaults and comments. Store them privately. They exclude rows and are unsuitable for backups.

### PostgreSQL 18 and 19 catalog comparison

Pass the complete snapshot as the first argument to `diffSchemas` and the intended single-schema DDL string as the second. Keep the same target version and use a trusted, consistent search path. Passing only `snapshot.sql` loses the catalog context.

| Area | Behavior when comparing a PostgreSQL snapshot to requested DDL |
| --- | --- |
| Primary keys, unique constraints, checks and foreign keys | An omitted name matches one equivalent catalog definition. Explicit names take priority. Foreign key actions and deferral still matter. |
| Defaults and checks | Matching scalar text, varchar, JSON and JSONB literal defaults can include catalog casts. Simple text and varchar checks can use literal `IN` lists or equivalent `= ANY` arrays. Arbitrary expressions can still require review. |
| Identity and serial columns | Identity defaults follow integer width, direction and bounds. Omitting a nondefault setting can require review. Serial recognition requires a conventionally named, owned sequence with standard settings and a matching default. Runtime counter values are excluded. |
| Indexes | The parser retains `INCLUDE` columns and explicit NULL ordering. Catalog comparison handles simple text predicates, built-in case conversion, text coalescing and JSON key extraction. Custom operators and overloaded functions require a trusted resolution context. |
| Triggers, policies and roles | Use `introspectPostgresCatalog` for review. The ordinary relation reader rejects user triggers, policies and row-level security. Supply trusted DDL for offline planning. |

#### Review two PostgreSQL catalogs

Use dedicated read-only connections with complete metadata visibility, the same major version and schema name, and consistent session settings. Put `pg_catalog` first in the search path followed by the trusted application schema. The callback must return all rows of the single query.

```js
import { introspectPostgresCatalog, reviewPostgresCatalog } from "sql-ddl-kit-diff";

export async function compareCatalogs(currentClient, desiredClient) {
  const target = { dialect: "postgresql", version: "18" };
  const capture = client => introspectPostgresCatalog(
    async sql => (await client.query(sql)).rows, target, "app"
  );
  const current = await capture(currentClient);
  const desired = await capture(desiredClient);
  return reviewPostgresCatalog(current, desired, target);
}
```

Check the top-level `identical` flag. The `tables` preview covers relations only. Review every entry in `changes` before acting on that preview. Each entry identifies an addition, removal or alteration with `before` and/or `after`. The object has a `kind`, a component-wise `path` and server-generated JSON text in `definition`. Use `JSON.parse` to inspect it. Never execute the definition. A missing object in either input is reported as drift. Protect snapshots and reports as sensitive data because routines and settings can contain secrets.

- Routine signatures distinguish overloads. Review function and procedure bodies, `SECURITY DEFINER`, per-routine settings, user trigger definitions and enablement.
- Inspect row security flags, policy commands, roles, predicates, owners, access lists and schema-local default privileges. This inventory excludes cluster role membership, global defaults and effective permission evaluation.
- Sequence metadata records ownership, integer type, bounds, start, increment, cache, persistence and cycle. Large numbers are strings. Extended snapshots keep the integer and `nextval` default for serial columns so a sequence option change stays separate from the column. Runtime counter changes do not create drift. Use explicit sequence DDL for planned changes and check live values separately before changing bounds.
- Enum order, domain constraints and defaults, composite fields, ranges, extension versions and index definitions are compared. Install and upgrade extensions separately. The report does not resolve every cross-schema dependency or support every server object.
- Catalog definitions can vary with search paths or formatting. Treat differences as review findings. The library never applies security changes or runs captured programs.

Run `DIFF_SUITES="pg-convergence-live pg-catalog-live" bash packages/diff/test/live.sh postgres:18 postgres:19` from the repository root after building. The live suites check repeated comparisons, populated tables, restricted roles, sequence continuity and program behavior in disposable databases.

### MySQL connection settings and stored programs

Use a dedicated connection with the application's session settings and the intended database selected. The account must see all tables, triggers, routines and events. A privilege-filtered inventory can look empty. Keep catalog files private because they contain executable SQL and definer names.

```js
import {
  diffSchemas,
  introspectMysqlCatalog,
  readMysqlContext,
  reviewMysqlCatalog,
} from "sql-ddl-kit-diff";

export async function reviewMySQL(connection, desiredCatalog) {
  const query = async sql => (await connection.query(sql))[0];
  const { target, session } = await readMysqlContext(query, {
    dialect: "mysql",
    version: "8.4",
  });
  const current = await introspectMysqlCatalog(query, target, session.db_name);
  return reviewMysqlCatalog(current, desiredCatalog, target);
}

export async function compareMySQLTable(connection, storedDDL, desiredDDL) {
  const query = async sql => (await connection.query(sql))[0];
  const { target, options } = await readMysqlContext(query, {
    dialect: "mysql",
    version: "8.4",
  });
  return diffSchemas(storedDDL, desiredDDL, target, options);
}
```

`readMysqlContext` returns database defaults, per-charset collations, connection settings and the raw session metadata. Review case sensitivity, foreign key restrictions, time zone, generated primary keys and increment settings separately. Changing the session requires a new capture. Hidden generated keys prevent context capture. Removing a possible server-generated invisible identity requires manual review.

`introspectMysqlCatalog` captures a table and view snapshot plus a separate inventory of triggers, procedures, functions and events. It reads the programs twice and rejects drift or missing definitions. The ordinary `introspectSchema` still rejects tables with detected triggers.

Compare **trusted server captures from the same schema and version**. For programs alone, call `planMysqlPrograms(current.programs, desired.programs)`. Omitted programs are preserved. Only use `{ dropMissing: true }` with complete inventories when deletion is intended. A changed trigger group needs every trigger sharing its table, timing and event. The plan rebuilds that group in action order. It reports definer changes separately.

These plans are for human review. Inspect the table changes, program drops, create definitions and any dependencies together. A table change lists every current program for inspection because bodies can contain dynamic SQL. The comparison preserves SQL text, including compound bodies, so formatting differences may require review. It does not parse arbitrary dump delimiters or infer a safe execution order across routines, views and events.

Before applying a reviewed plan, check grants, event scheduling and definer accounts. Verify the selected schema, use the recorded session settings, pause affected writers and send each definition separately. DDL can commit implicitly. Preserve original definitions and grants for recovery, then capture again and verify behavior with test rows.

## Check for drift after deployment

Capture a new snapshot after your migration tool finishes. Compare it with the expected schema and inspect any remaining changes. An empty result means the modeled definitions match. Validate data separately.

```js
import { diffSchemas, introspectSchema } from "sql-ddl-kit-diff";

export async function remainingChanges(query, config, schema, desired) {
  const observed = await introspectSchema(query, config, schema);
  return diffSchemas(observed, desired, config);
}
```

## Qualified names and dependent objects

Use fully qualified table and foreign key references when comparing multiple namespaces offline. Schema-local names can be reused across namespaces. The planner books removal before reuse for PostgreSQL relations and named keys, and for MySQL foreign keys and checks. Ambiguous switches between qualified and unqualified table names require manual review. The package does not infer an arbitrary server search path. Catalog capture and impact assessment each operate on one namespace.

Simple views can retain explicit columns through unrelated base-table additions. Compatible appended view outputs are supported when dependent projections stay valid. Review wildcard expansions and predicate dependencies. PostgreSQL sequence option normalization preserves equivalent declarations. Changing sequence settings still needs manual review.

## Comparison limits

- A pair of schemas alone cannot establish rename intent. `compare()` treats different names as different columns. Without explicit mappings, `diffSchemas()` and `kit.diff()` report a drop and an addition.
- For order-only changes, `columnOrderQuery` generates a SELECT projection. Physical PostgreSQL column reordering, partition changes requiring data movement and session changes need a separate migration. Implicit indexes are outside the independent index diff. The model-only `compareTables` rejects non-table drift. Use the SQL APIs to plan supported additions.
- A successful preview only establishes agreement within the parser’s model. It cannot guarantee engine acceptance or data safety. An empty result describes the final modeled schema, so data-only operations such as TRUNCATE can be invisible.
- Normalization covers known dialect aliases, implicit defaults and common expression spellings. An uncertain equivalence can still produce a change. The local core parser includes standalone MySQL `CREATE SPATIAL INDEX` support. Build the workspace core before testing.
- Syntax errors from [sql-ddl-kit](https://www.npmjs.com/package/sql-ddl-kit) propagate to the caller.

</details>

<details>
<summary>Benchmarks, runnable examples and verification</summary>

## Performance

Run `npm run benchmark:scale -w sql-ddl-kit-diff` to measure the standalone comparator on schemas with one changed table. On Node versions exposing the V8 allocation counter, `standaloneAllocatedMiB` includes temporary allocations during comparison. The separate `peakMiB` metric measures peak resident memory across the whole process.

The local Node.js 26.3.1 benchmark ran each synthetic schema in a separate process. Each schema had three columns per table, one primary key per table and one added column in the target. Times are individual measurements in milliseconds. Comparison and preview each include parsing. Peak RSS includes the runtime and replay check. Other database tests were running concurrently.

| Tables | MySQL parse / diff / preview | PostgreSQL parse / diff / preview | Peak MiB MySQL / PostgreSQL |
|---:|---:|---:|---:|
| 10 | 9 / 15 / 10 | 7 / 10 / 9 | 63 / 68 |
| 100 | 12 / 33 / 48 | 13 / 39 / 46 | 91 / 97 |
| 500 | 24 / 130 / 191 | 28 / 131 / 199 | 168 / 172 |
| 1,000 | 35 / 215 / 308 | 41 / 215 / 340 | 211 / 215 |
| 5,000 | 125 / 865 / 1,747 | 148 / 1,002 / 1,673 | 461 / 472 |

For the Zabbix 7.0.9 schema (203 tables and 1,571 columns), adding a column and index took a median of 293 ms for a MySQL 26.10 preview and 286 ms for PostgreSQL 19 over five runs each. These measurements exclude database execution. Schema complexity, hardware and runtime load affect the results.

## Runnable examples

From the repository root, install the workspace dependencies with `npm ci`. Run `npm run test:examples -w sql-ddl-kit-diff` to build all three packages and exercise these examples in disposable containers.

| Program | What it demonstrates |
|---|---|
| `packages/diff/examples/review.mjs` | Compare two SQL files. Write JSON to stdout. Identical schemas produce an empty `sql` field. |
| `packages/diff/examples/edition-api.mjs` | Use an application-defined field list with Ajv, reject supplied generated columns, and preview a shelf index on a SHA-256 path hash. The application requires a nonempty JSON path explicitly. |
| `packages/diff/examples/preflight.mjs` | Read session settings and check existing rows. The database test runs this function before and after repairing incompatible rows. |

```sh
node packages/diff/examples/edition-api.mjs mysql 8.4
node packages/diff/examples/edition-api.mjs postgresql 18
node packages/diff/examples/review.mjs mysql 8.4 examples/authors/current.sql examples/authors/desired.sql > review.json
```

The programs use repository dependencies. The installed diff package does not depend on Ajv or a database driver. Only the disposable test harness applies example DDL.

## Verification

| Command from the repository root | Evidence |
|---|---|
| `npm run release:check -w sql-ddl-kit-diff` | Coverage, package exports, installed regression suite and strict TypeScript |
| `npm run test:endurance -w sql-ddl-kit-diff` | Repeated planning and replay with a 128 MiB old-space limit |
| `npm run test:matrix -w sql-ddl-kit-diff` | Full Docker run including data checks, locks, scale and Zabbix |
| `npm run test:scope -w sql-ddl-kit-diff` | Cross-schema keys, cycles and reuse of object names |
| `npm run test:impact -w sql-ddl-kit-diff` | Catalog estimates and thresholds on populated tables |
| `npm run test:scale -w sql-ddl-kit-diff` | 100,000 rows, 20 violations and clean preflight after repair |
| `npm run test:package -w sql-ddl-kit-diff` | Offline tarball installation, strict TypeScript and ESM |
| `npm run test:index -w sql-ddl-kit-diff` | Lock contention, query plans and index rollback |
| `npm run test:catalog -w sql-ddl-kit-diff` | Read-only catalog capture and drift detection |
| `npm run test:verify -w sql-ddl-kit-diff` | Two disposable schemas, seeded rows and deliberate mismatch |
| `npm run test:risk -w sql-ddl-kit-diff` | Verify locking, rewrites, truncation and rounding in Docker |
| `npm run test:large -w sql-ddl-kit-diff` | Compare a generated migration against an independent migration on Zabbix 7.0.9 |
| `npm run benchmark:scale -w sql-ddl-kit-diff` | Synthetic schemas from 10 to 5,000 tables, including replay checks |
| `npm run benchmark -w sql-ddl-kit-diff` | Five preview timings per dialect and process peak RSS |

The large test and benchmark use the core checksum-verified Zabbix fixture. Provide `ZABBIX_DEB` to use a cached archive. Otherwise the helper downloads it. Docker tests run on isolated containers with no published ports.

From the repository root, build the core and run the coverage and Docker suites.

```sh
npm run build
npm run coverage -w sql-ddl-kit-diff
npm run test:live -w sql-ddl-kit-diff
npm run test:diff:transitions
npm run test:diff:compatibility
npm run test:diff:fuzz
npm run test:diff:automatic
```

The transition suite tests 3,328 transitions on each supported server. It covers every ordered pair within two sets of definitions. The 48 integer definitions vary width, nullability, default, inline check and secondary index. The 32 VARCHAR definitions vary width, nullability, quoted default, unique constraint and length check. Each step compares catalog metadata and a retained row with a fresh target table. When the target allows an omitted value, a second insert checks the actual default. Separate inserts check timestamp and arithmetic defaults. Set `KIT_JOBS=1` to run one Docker container at a time. This matrix covers those combinations only.

The fuzz suite checks 250,000 reproducible comparisons offline, including 150,000 through the standalone comparator. The automatic suite runs 4,096 transitions per database version and 120 order permutations per MySQL version. The compatibility suite runs 100 balanced samples per server against Docker and verifies rollback for the reversible index cases. See the [optional comparison with Skeema and migra](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/packages/diff/test/compare-tools.md).

The compatibility suite also executes 1,000 reproducible migration pairs per server and compares each result with an independently created target. It also checks type conversions, failed writes, composite foreign keys, dependency cycles, JSON expressions, partition layouts, MySQL row formats and PostgreSQL enums, domains and pgvector. The Docker containers have no published ports. Use `KIT_JOBS=1` to limit parallelism.

The compatibility suite also replays four pinned Mattermost migrations forward, backward and forward again. It checks retained data, column order and keys against a separate schema. The MySQL fixture for migration 103 leaves an unindexed column behind on rollback. The test verifies this discrepancy and compares the generated rollback with the previously captured schema.

Additional Docker checks compare functional indexes, generated values and CHECK enforcement. A catalog round trip exercises the class, plugin and function on equivalent inputs, including serialized snapshots. Only the plugin and function take snapshots directly. Use `readSnapshot(snapshot, config)` to obtain SQL for the standalone comparator.

The combined Docker suite checks 60 additional schema pairs per server by default. It runs generated DDL on populated tables, inserts a row using the new defaults, then compares rows and catalog definitions against an independent CREATE. It also checks available rollback SQL, storage changes and PostgreSQL locks. A stable InnoDB table ID alone cannot prove that a migration was instant.

Failures print the seed, input schemas and plan and save a JSON file in the system temporary directory. To replay seed 15 from the repository root, run

```sh
npm run build:kit
DIFF_SEED=15 DIFF_CASES=1 DIFF_SUITES=combined-live bash packages/diff/test/transitions.sh
```

Three cases deserve extra care when reviewing a plan.

- PostgreSQL scalar conversions from text use an explicit `USING` cast when required. Invalid input can abort a migration. Check existing values and review date and time settings.
- PostgreSQL rejects indexes that depend on virtual generated columns. Use a stored generated column or index a supported expression directly.
- MySQL can reject type changes on either side of a retained foreign key. The planner stops for review when the change would require interrupting referential integrity.

The offline suite includes 2,000 seeded pairs and 200 replay histories. It enforces 100% line, branch and function coverage of the compiled diff modules. The live suite uses isolated MySQL 8.4, 9.7, 26.7 and 26.10, PostgreSQL 18 and 19, and pgvector on both PostgreSQL versions. It compares paired catalogs, replays DDL, checks foreign key order, verifies JSON-derived hashes and confirms that indexed renames preserve stored values. These checks exercise selected cases. They do not prove that every input is safe.

</details>
