# Parse JSON paths

A path can appear as a literal inside an expression, as a value assembled at runtime or as standalone path text. Use `parseJsonPath` for the text itself, without SQL string delimiters.

## Quoted keys

```js
import { parseJsonPath } from "sql-ddl-kit";

const path = parseJsonPath('$.files[0]."a.b"', {
  dialect: "mysql", version: "26.10"
});
console.log(JSON.stringify(path.segments));
```

```json
[
  { "kind": "Root" },
  { "kind": "Property", "name": "files" },
  { "kind": "ArrayIndex", "index": 0 },
  { "kind": "Property", "name": "a.b" }
]
```

The period in `"a.b"` belongs to the key. In SQL, check the enclosing function or operator's `jsonPaths` array. Each step of a PostgreSQL chain such as `j -> 'items' -> 0` belongs to its own operator. With `j #>> '{items,0}'`, the last step can be `KeyOrIndex` because the container could be an object or array.

## Filters and arithmetic

Both targets recognize inclusive ranges such as `$.nums[1 to last - 1]`. PostgreSQL also accepts predicates and arithmetic inside paths. MySQL commonly applies the comparison in SQL after extraction.

```js
import { parseJsonPath } from "sql-ddl-kit";

const path = parseJsonPath(
  "$.items[*] ? (@.price * 2 >= $min && @.price < 10).price",
  { dialect: "postgresql", version: "19" }
);
const filter = path.segments.find(step => step.kind === "Filter");
console.log(JSON.stringify({ operator: filter.predicate.operator }));
```

```json
{ "operator": "&&" }
```

For a top-level arithmetic or predicate expression, inspect `path.expression`. Its access nodes have their own segments and the top-level `segments` can be empty.

## Dynamic paths

```js
import { parseExpression, resolveJsonPath } from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" };
const call = parseExpression("JSON_EXTRACT(j, CONCAT('$.', k))", mysql);
const spec = call.dynamicPaths[0];
const path = resolveJsonPath(spec, "$.name", mysql);
console.log(JSON.stringify({
  argument: spec.argument,
  builder: call.args[spec.argument].name,
  path: path.raw
}));
```

```json
{ "argument": 1, "builder": ["CONCAT"], "path": "$.name" }
```

`argument` is zero-based. A variadic path can also have a `count`. Supply the evaluated value yourself. The parser does not run `CONCAT` or evaluate predicates. A recognized SQL expression may retain an unsupported literal without path annotations. A direct unsupported `parseJsonPath` call throws `SyntaxError`.

Limit standalone path length separately from the SQL lexer limits. Path expressions have a depth limit of 100.

## Dialect differences

MySQL accepts array offsets through `4294967295` and rejects descending ranges such as `$[2 to 1]`. PostgreSQL accepts that range. In a PostgreSQL path, use `@` inside filters and `last` inside array subscripts. For instance, `$.items ? (@.prices[last] > 0)` has a comparison predicate. A bare value such as `$.items ? (@.price)` is invalid.

[All guides](README.md) · [Dependency graph](dependency-graph.md) · [Live path checks](../packages/core/test/paths/check.js)

## Input limits

`parseJsonPath` and `resolveJsonPath` accept `maxInputLength` and `maxTokens`
in the database configuration. Paths exceeding a limit throw a `SyntaxError`.
Use smaller limits for external requests and apply a separate request size cap.
See the [security policy](../SECURITY.md) for defaults.
