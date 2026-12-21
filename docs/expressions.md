# Inspect SQL expressions

`parseExpression` turns one expression into a syntax tree. Use `inferExpression` when you also need a result type or diagnostics. For generated columns, validate the complete table so the parser can check column references and function restrictions.

## MySQL

This rule calculates a delivery date using two columns. The interval size can itself be an expression.

```js
import { inferExpression } from "sql-ddl-kit";

const delivery = inferExpression(
  "DATE_ADD(ordered, INTERVAL GREATEST(days, 1) DAY)",
  { dialect: "mysql", version: "8.4" },
  { columns: { ordered: "date", days: "int" } }
);
console.log(delivery.type);
```

```text
date
```

## PostgreSQL

A pattern and an array comparison can share a single predicate.

```js
import { parseExpression } from "sql-ddl-kit";

const predicate = parseExpression(
  "title ILIKE 'dev%' AND score >= ALL(ARRAY[60, 80])",
  { dialect: "postgresql", version: "18" }
);
console.log(predicate.operator, predicate.left.operator, predicate.right.quantifier);
```

```text
AND ILIKE ALL
```

## Expression coverage

| Family | Examples |
| --- | --- |
| Arithmetic, logic and control flow | `CASE`, `COALESCE`, nested calls, comparison and bitwise operators |
| Strings and patterns | `TRIM`, `POSITION`, `SUBSTRING`, `LIKE … ESCAPE`, MySQL `REGEXP`, PostgreSQL `SIMILAR TO` |
| Temporal | `EXTRACT`, MySQL `TIMESTAMPDIFF`, PostgreSQL `AT TIME ZONE` |
| Collections | PostgreSQL array constructors, subscripts and quantified comparisons, MySQL `MEMBER OF` |
| Conversion | `CAST`, MySQL `CONVERT`, PostgreSQL `::` |
| SQL/JSON | `JSON_VALUE` with typed results and defaults, PostgreSQL `JSON_QUERY`, `JSON_EXISTS`, `JSON_OBJECT` and `JSON_ARRAY` |
| Aggregates | `DISTINCT`, MySQL `GROUP_CONCAT`, PostgreSQL `FILTER` and `WITHIN GROUP` |
| Window functions | `OVER`, named windows, partition and order keys, window frames, PostgreSQL frame exclusions |
| Subqueries | Scalar `SELECT`, `EXISTS`, `IN`, quantified comparisons, parenthesized joins, derived tables, CTEs, `UNION`, `INTERSECT` and `EXCEPT` |
| Table sources | `VALUES`, `TABLE`, `JSON_TABLE` with nested columns, PostgreSQL `ROWS FROM` and `WITH ORDINALITY` |
| Query clauses | PostgreSQL recursive `SEARCH` and `CYCLE`, `GROUPING SETS`, `FETCH WITH TIES`, MySQL index hints, `WITH ROLLUP`, row locks |

## Parsing and validation answer different questions

The parser preserves query expressions so a tool can inspect their structure. A window function can run in a query, but neither database allows it in a generated column.

```js
import { parseExpression, validateSchema } from "sql-ddl-kit";

const config = { dialect: "postgresql", version: "19" };
const total = "sum(amount) OVER (PARTITION BY customer_id ORDER BY id)";
const expression = parseExpression(total, config);
const ddl = `CREATE TABLE orders (
  id integer,
  customer_id integer,
  amount numeric,
  running_total numeric GENERATED ALWAYS AS (${total}) STORED
)`;
console.log(expression.kind, expression.aggregate.over.partitionBy[0].name[0]);
console.log(validateSchema(ddl, config).valid);
```

```text
Call customer_id
false
```

### Reading the new nodes

- `Call.aggregate` records the ordering, filter and window clauses. `Call.sqlJson` records the SQL/JSON clauses. Each `defaultArgument` is an index into the same call's `args`.
- `Subquery` is a new member of the `Expression` union. Add a branch for it in exhaustive TypeScript switches. Its `mode` distinguishes a scalar query, `EXISTS` and an array query.
- A PostgreSQL slice such as `prices[lo:hi]` has a `Subscript` node with `slice: "both"`. The index list contains the supplied bounds in order. Empty arrays need explicit type information. If array lengths vary by row, the server may detect incompatible dimensions only when writing data.

## Resolve column names inside subqueries

Pass the types of the outer row in `columns` and the tables available to nested queries in `tables`. Use the table name as written in the query, including a schema prefix when present. The query can introduce its own aliases.

```js
import { inferExpression } from "sql-ddl-kit";

const latest = inferExpression(
  "(SELECT max(o.total) FROM orders AS o WHERE o.customer_id = current_id)",
  { dialect: "postgresql", version: "18" },
  {
    columns: { current_id: "int" },
    tables: { orders: { customer_id: "int", total: "numeric" } }
  }
);
console.log(latest.type, latest.valid);
```

```text
numeric true
```

The analyzer resolves projections across parenthesized joins, derived tables, CTEs and set operations. If an inner table might shadow an outer column and its metadata is missing, look for `UNRESOLVED_SUBQUERY`. An isolated named window can produce `UNRESOLVED_WINDOW`. Check diagnostics when `valid` is `null`.

### What still depends on the server

Inference describes expression results. A scalar subquery can return too many rows at runtime. PostgreSQL can also reject `ARRAY[a, b]` when array columns differ in size or lower bounds. For this case the engine returns `UNRESOLVED_ARRAY_DIMENSIONS` when the types alone cannot establish compatibility. Constant constructors above six dimensions produce `ARRAY_RANK_LIMIT`.

The parser handles queries embedded in expressions. It does not execute SQL, plan queries, validate every clause of a standalone SELECT or discover database objects automatically. Some extension-specific function syntax and recursive query restrictions still require server verification.

## Start from table DDL

In a parsed `CreateTable`, find the column and its constraint with `kind === "Generated"`. Inspect `constraint.storage` and `constraint.tree`. Compare the [complete MySQL tree](../packages/core/examples/documents.ast.json) with the [PostgreSQL example](../packages/core/examples/documents.postgresql.ast.json).

The grammar also recognizes constructs such as `CASE`, `BETWEEN`, `IN`, casts and array constructors. Standalone expressions support MySQL `?` and PostgreSQL `$1` parameters. Parsing does not evaluate the expression or establish whether the target accepts it in a generated column.

[All guides](README.md) · [JSON paths](json-paths.md) · [Type inference](type-inference.md) · [Validation](validation.md)
