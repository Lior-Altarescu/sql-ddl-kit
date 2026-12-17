# Inspect a generated expression

`parseExpression` accepts a single SQL expression. Use it to inspect function arguments without splitting on commas or searching SQL text. The example below extracts the JSON access inside a MySQL digest.

```js
import { parseExpression } from "sql-ddl-kit";

const tree = parseExpression(
  "SHA2(LOWER(metadata ->> '$.path'), 256)",
  { dialect: "mysql", version: "26.10" }
);
const lower = tree.args[0];
const access = lower.args[0];
console.log(JSON.stringify({
  functions: [tree.name[0], lower.name[0]],
  operator: access.operator,
  column: access.left.name,
  path: access.jsonPaths[0].raw,
  bits: tree.args[1].text
}));
```

```json
{
  "functions": ["SHA2", "LOWER"],
  "operator": "->>",
  "column": ["metadata"],
  "path": "$.path",
  "bits": "256"
}
```

The literal retains its SQL spelling, so `"256"` here is the text of a numeric token. This example assumes a known input shape. For arbitrary input, narrow each node by `kind` before reading `Call.args`, `Binary.left` or `Literal.text`. A qualified function or reference name is an array of identifier parts.

## Start from table DDL

In a parsed `CreateTable`, find the column and its constraint with `kind === "Generated"`. Inspect `constraint.storage` and `constraint.tree`. Compare the [complete MySQL tree](../packages/core/examples/editions.ast.json) with the [PostgreSQL example](../packages/core/examples/editions.postgresql.ast.json).

The grammar also recognizes constructs such as `CASE`, `BETWEEN`, `IN`, casts and array constructors. Standalone expressions support MySQL `?` and PostgreSQL `$1` parameters. Parsing does not evaluate the expression or establish whether the target accepts it in a generated column.

[All guides](README.md) · [JSON paths](json-paths.md) · [Type inference](type-inference.md) · [Validation](validation.md)
