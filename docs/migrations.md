# Replay migrations

To answer “what would this change leave behind?”, concatenate the starting schema and migrations in execution order, separating complete statements with semicolons. Keep the input sequence around if you need an audit trail.

```js
import { buildSchema, parse } from "sql-ddl-kit";

const target = { dialect: "postgresql", version: "19" };
const sql = `
  CREATE TABLE products (id int PRIMARY KEY, price numeric(9,2));
  CREATE INDEX by_price ON products(price);
  ALTER TABLE products RENAME COLUMN price TO amount;
`;
const schema = buildSchema(sql, target);
console.log(JSON.stringify({
  steps: parse(sql, target).map(s => s.kind),
  columns: schema.getTable("products").columns.map(c => c.name),
  indexedColumn: schema.indexes[0].columns[0].name
}));
```

```json
{
  "steps": ["CreateTable", "CreateIndex", "AlterTable"],
  "columns": ["id", "amount"],
  "indexedColumn": "amount"
}
```

The index retains its original name while its key follows the renamed column. Source spans refer to the input. Read the replayed tree when you need updated references.

## Verify a change

1. Run `buildSchema` over the full sequence. A missing table or duplicate object can throw during replay.
2. Call [`validateSchema`](validation.md) on the same SQL and target. It analyzes the final state. For intermediate checks, validate complete prefixes too.
3. Apply trusted DDL to a disposable server matching production. Exercise representative rows, rollback and reapplication if available. Check keys, default values and index definitions against the catalog.

Replay consumes supplied DDL. It does not generate a schema diff, run data backfills, model transactions or guarantee that intermediate changes are safe for existing rows.

For examples see the [advanced ALTER fixtures](../packages/core/test/migrations-advanced.js). In a source checkout, `npm run test:matrix -- real` checks selected Quartz and Mattermost changes on both engines. The harness extracts DDL from upstream migrations. It does not parse arbitrary prepared statements or application logic.

[All guides](README.md) · [Inspect a schema](schema-builder.md) · [Coverage limits](compatibility.md)
