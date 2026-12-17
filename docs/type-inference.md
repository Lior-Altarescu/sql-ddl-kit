# Infer expression types and conversion risks

Use `inferExpression` to review an expression before adding it to a table. Provide the input column types, the ordered parameter types and an optional destination. The analyzer accepts SQL text or a tree returned by `parseExpression`.

```js
import { inferExpression } from "sql-ddl-kit";

const result = inferExpression(
  "abs(n + $1)",
  { dialect: "postgresql", version: "19" },
  { columns: { n: "int" }, parameters: ["numeric"], destination: "smallint" }
);
console.log(JSON.stringify({
  resultType: result.type,
  promotedColumn: result.tree.children[0].children[0].convertedTo,
  conversion: result.conversion,
  risks: result.risks
}));
```

```json
{
  "resultType": "numeric",
  "promotedColumn": "numeric",
  "conversion": "assignment",
  "risks": ["rounding", "overflow"]
}
```

The integer column is promoted for the addition. Assigning that numeric result to `smallint` can lose precision or exceed its range. These risks depend on values supplied at runtime.

| Conversion | Meaning |
| --- | --- |
| `exact` | Source and destination share a base type |
| `implicit` | The server can coerce the expression automatically |
| `assignment` | A conversion exists in assignment context |
| `explicit` | The destination requires an explicit cast |
| `incompatible` | No supported conversion or a rejected literal |
| `runtime` | Actual contents determine acceptance |
| `unknown` | The analyzer could not resolve the conversion |

## Supplying enough information

PostgreSQL `$1` refers to the first parameter type. MySQL `?` consumes entries from left to right. A missing parameter type can produce `UNBOUND_PARAMETER`. PostgreSQL string literals can begin with type `unknown` until the surrounding expression resolves them. SQL NULL has its own `null` marker.

For supported expressions, inspect `tree.length`, `precision` and `scale`. Length measures characters for text and bytes for binary values. In schema validation, inspect the `expressions` array for generated columns, defaults, checks and index expressions.

[All guides](README.md) · [MySQL output](../packages/core/examples/inference.mysql.json) · [PostgreSQL output](../packages/core/examples/inference.postgresql.json)
