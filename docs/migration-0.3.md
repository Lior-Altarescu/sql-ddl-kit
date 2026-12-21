# Upgrade generated-column tooling

Use core 0.3.0 with types 0.2.0, JSON Schema 0.3.0 and diff 0.2.0. Applications that only use the parser can install core alone. Keep the plugins on the same core version to share models.

## Review a pricing change

The existing formula returns null when tax is missing. The new formula treats missing tax as zero. Inspect both the database change and the read schema from the same prepared model.

```js
import { DDLKit } from "sql-ddl-kit";
import { diff } from "sql-ddl-kit-diff";
import { jsonSchema } from "sql-ddl-kit-json-schema";

const kit = new DDLKit({ dialect: "postgresql", version: "18" })
  .use(diff)
  .use(jsonSchema);
const source = `CREATE TABLE products(
  price INT, tax INT,
  total INT GENERATED ALWAYS AS (price + tax) STORED
);`;
const desired = kit.buildSchema(
  source.replace("price + tax", "price + coalesce(tax, 0)")
);
const plan = kit.diff(source, desired);
const read = kit.jsonSchema(desired, { includeGeneratedExpressions: true });
const total = read.schemas.products.properties.total;
console.log(plan.sql);
console.log(plan.risk.level, plan.risk.changes[0].table_rewrite);
console.log(total["x-sql-generated"].dependencies.join(", "));
console.log(kit.diff(source + plan.sql, desired).identical);
```

```text
ALTER TABLE "products" ALTER COLUMN "total" SET EXPRESSION AS ("price" + coalesce("tax", 0));
high true
price, tax
true
```

The last line replays the proposed SQL offline. It verifies the resulting definition. Actual row values and lock durations depend on the server and workload. For this change `rollbackSQL` is null. Read `rollbackReason` before deciding how to deploy it.

| Same change | DDL | Expected work | Ordinary access during the operation |
| --- | --- | --- | --- |
| PostgreSQL stored | `SET EXPRESSION AS` | Recompute stored values and rewrite the table | Reads and writes blocked |
| PostgreSQL virtual | `SET EXPRESSION AS` | Update metadata | Reads and writes blocked |
| MySQL InnoDB stored or virtual | `MODIFY COLUMN` | Copy the table | Writes blocked |

The MySQL test forces `ALGORITHM=INPLACE` separately to verify rejection. Generated SQL leaves algorithm and lock selection to the database. The test also compares physical storage identifiers and queries rows with and without tax.

## TypeScript changes

- Add a `Subquery` branch to exhaustive switches on `Expression.kind` and a `SetExpression` branch to switches on `AlterAction.kind`. Subqueries can parse successfully in locations where the database rejects them. Check semantic diagnostics.
- Pass table definitions through `inferExpression` options when resolving nested queries. See [expression examples](expressions.md).
- The optional `includeGeneratedExpressions` flag exposes original SQL literals. Enable it only for consumers that can see the source. Direct dependencies reflect current column names, including renames. JSON Schema 0.4 includes generated columns as read-only properties in every row schema.

[All guides](README.md)
