# Decide how to handle a schema

## System columns

`RESERVED_SYSTEM_COLUMN` identifies a column name the target reserves. PostgreSQL checks the parsed identifier against `ctid`, `xmin`, `xmax`, `cmin`, `cmax` and `tableoid`. For instance, unquoted `CTID` folds to `ctid` and conflicts, while quoted `"CTID"` is distinct. InnoDB compares `DB_ROW_ID`, `DB_TRX_ID` and `DB_ROLL_PTR` case-insensitively.

```js
import { DDLKit } from "sql-ddl-kit";

const kit = new DDLKit({ dialect: "postgresql", version: "18" });
const result = kit.validate("CREATE TABLE docs(ctid INT);");
console.log(result.diagnostics[0].code);
```

```text
RESERVED_SYSTEM_COLUMN
```

These checks follow [PostgreSQL attribute validation](https://github.com/postgres/postgres/blob/d51f749a56ca18dde00ba388462d1aadba4ead37/src/backend/catalog/heap.c#L469-L486) and the [InnoDB reserved name check](https://github.com/mysql/mysql-server/blob/14f6f5119f993f74a8514352108d9337182d5be5/storage/innobase/dict/dict0dict.cc#L2029-L2046). They were tested on disposable database servers.

## Generated expressions

Validate the SQL against the target you intend to deploy. A statement can parse successfully and still violate a server rule. This MySQL target rejects `MD5` in a generated column.

```js
import { validateSchema } from "sql-ddl-kit";

const result = validateSchema(
  "CREATE TABLE documents (s TEXT, h CHAR(32) AS (MD5(s)) STORED)",
  { dialect: "mysql", version: "26.10" }
);
console.log(JSON.stringify({
  valid: result.valid,
  complete: result.complete,
  issues: result.diagnostics.map(({ column, code }) => ({ column, code }))
}));
```

```json
{
  "valid": false,
  "complete": true,
  "issues": [{ "column": "h", "code": "DISALLOWED_GENERATED_FUNCTION" }]
}
```

## Three outcomes

| `valid` | What the analyzer established | Suggested review action |
| --- | --- | --- |
| `true` | No detected errors or unresolved warnings | Check the migration on a matching server |
| `false` | At least one error | Stop and inspect diagnostic codes and source spans |
| `null` | Warnings without a confirmed error | Provide missing context or request review |

`complete` records whether warnings remain. A confirmed error can coexist with `complete: true`. Use `result.valid === true` if the next step requires an unambiguous pass. Branch on severity and code, since human-readable messages can change.

## Failures before the report

Catch `SqlSyntaxError` for malformed SQL. Unsupported targets can throw `RangeError` and replay conflicts, such as a duplicate table, can throw before semantic checks. Avoid treating an exception as an empty diagnostic list.

Validation inspects the final schema. Per-row conversions, omitted migration steps, locks and privileges still need independent checks. Inspect `expressions[].risks` for possible write-time problems even when the declaration is valid.

[All guides](README.md) · [Conversion risks](type-inference.md) · [Full validation output](../packages/core/examples/validation.json)
