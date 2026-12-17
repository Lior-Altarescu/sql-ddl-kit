# Decide how to handle a schema

Validate the SQL against the target you intend to deploy. A statement can parse successfully and still violate a server rule. This MySQL target rejects `MD5` in a generated column.

```js
import { validateSchema } from "sql-ddl-kit";

const result = validateSchema(
  "CREATE TABLE editions (s TEXT, h CHAR(32) AS (MD5(s)) STORED)",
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
