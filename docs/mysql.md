# Match the MySQL session

Choose `9.7`, `26.7` or `26.10`. Pin the target's initial session settings when replaying a dump. A mode change can alter how the lexer reads quotes or how the analyzer types arithmetic.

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
