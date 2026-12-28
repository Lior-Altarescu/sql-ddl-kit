# Match the MySQL session

Choose `8.4`, `9.7`, `26.7` or `26.10`. Pin the target's initial session settings when replaying a dump. A mode change can alter how the lexer reads quotes or how the analyzer types arithmetic.

## MySQL indexes

The parser distinguishes index visibility (`/*!80000 INVISIBLE */`) from column visibility (`/*!80023 INVISIBLE */`). Handle the new `AlterIndexVisibility` action in exhaustive AST switches. A primary key with prefix lengths or sort directions exposes `parts` alongside its ordered column names.

## MySQL 8.4 LTS

Pass `{ dialect: "mysql", version: "8.4" }` to use the 8.4 catalog. For example, 8.4 accepts an inline `REFERENCES` clause on a column but creates no foreign key for it. The AST retains the clause while the replayed model reflects the database. To enforce referential integrity, declare the key on the table.

```js
import { DDLKit } from "sql-ddl-kit";

const kit = new DDLKit({ dialect: "mysql", version: "8.4" });
const parent = "CREATE TABLE parent(id INT PRIMARY KEY);";
const inline = "CREATE TABLE child(pid INT REFERENCES parent(id));";
const explicit = "CREATE TABLE child(pid INT, FOREIGN KEY(pid) REFERENCES parent(id));";
console.log(kit.buildSchema(parent + inline).relationships.length);
console.log(kit.buildSchema(parent + explicit).relationships.length);
```

```text
0
1
```

The 8.4 catalog contains 436 function names. This target rejects the `VECTOR` type. For InnoDB, repeated instant column changes can reach the [64 row-version limit](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html). Once that happens, an eligible change may require a rebuild. The DDL alone cannot tell you the current physical row-version count.

## Signed subtraction and quoted identifiers

```js
import { validateSchema } from "sql-ddl-kit";

const result = validateSchema(`
  SET SESSION sql_mode = 'ANSI_QUOTES,NO_UNSIGNED_SUBTRACTION';
  CREATE TABLE "ledger" (
    amount INT UNSIGNED,
    delta BIGINT AS (amount - 1),
    title VARCHAR(20) COLLATE utf8mb4_bin
  ) DEFAULT CHARSET=utf8mb4;
`, { dialect: "mysql", version: "26.10", characterSet: "utf8mb4" });

console.log(JSON.stringify({
  amountUnsigned: result.columns[0].unsigned,
  subtractionUnsigned: result.expressions[0].tree.unsigned,
  titleCollation: result.columns[2].collation
}));
```

```json
{
  "amountUnsigned": true,
  "subtractionUnsigned": false,
  "titleCollation": "utf8mb4_bin"
}
```

`ANSI_QUOTES` allows `"ledger"` as an identifier. `NO_UNSIGNED_SUBTRACTION` gives the subtraction a signed result even though its input is unsigned.

- `sqlMode` accepts a comma-separated string or array. An empty string disables the default modes.
- Set `characterSet` and `collation` for defaults. Use `connectionCharacterSet` and `connectionCollation` for literals and client settings.
- `divPrecisionIncrement` affects decimal division. The default increment is four.
- Literal `SET NAMES`, `sql_mode` and `div_precision_increment` changes affect subsequent statements. Computed session variables and some runtime mode effects are outside the model.

## Check functions in context

Use `getFunctions(target, "SHA2")` to inspect the signature. Validate the entire table to catch restrictions on generated expressions. For the tested snapshots, a stored generated column accepts `SHA2(s, 256)` and rejects `MD5(s)`. Eligibility can depend on the context, argument types and server version.

## Diagnose generated columns

Place the generation clause immediately after the data type. For example, use `total INT AS (qty * price) STORED NOT NULL`. A repeated or misplaced generation clause raises `SqlSyntaxError`. Combining a generated column with `ON UPDATE` produces the validation diagnostic `GENERATED_ON_UPDATE`.

The optional `Column.visibility` field records explicit `VISIBLE` or `INVISIBLE` attributes as lowercase strings. MySQL also emits `/*!80023 INVISIBLE */` in `SHOW CREATE TABLE`. The parser recognizes this specific guard. A table with only invisible columns produces `NO_VISIBLE_COLUMN`. A trailing `COLLATE` on a generated column is stored with its type modifiers.

[All guides](README.md) · [Generated expression example](expressions.md) · [MySQL session output](../packages/core/examples/settings.mysql.json) · [Function tests](../packages/core/test/paths/advanced.js)

## Verify a MySQL migration

Start with a populated disposable database. Capture its connection settings and full table definitions, including external parents. Compare raw requested DDL with the current definitions. Check the changes and preflight results, apply the reviewed statements and compare again. The second plan should be empty. Verify retained rows, generated values, the next ID, duplicate rejection and referential actions separately.

An anonymous foreign key can match its server-generated symbol and an ordinary supporting index. Explicitly named constraints remain significant. With `combineCompatibleAlters`, adjacent foreign key drops and anonymous additions on one table can share an ALTER. Reusing a named symbol can require separate statements. Protect writes during that gap. The planner never needs to turn off foreign key checks for the anonymous replacement.

### Replay private comparisons

After `npm run build:kit`, run `node scripts/replay-mysql.mjs < /path/to/private.jsonl` locally. Each line is one JSON object containing `current` (the stored DDL), `desired` (the original request), optional `version`, `settings`, `options` and `expected`. The expected outcome is `empty` by default, or `change` or `review`. Pass external parents in `options.referenceSchema`. Omit version to compare a portable SQL pair on all four targets. Use the observed version for server-specific SQL.

The offline replay prints counts and failing line numbers. It exits unsuccessfully on unexpected results, malformed inputs or an empty dataset. It executes no SQL. A successful replay cannot establish server upgrade compatibility. For upgrades, also run the live suite on each server version and compare independently created catalogs.
