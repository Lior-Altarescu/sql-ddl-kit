# Parse and regenerate SQL

Use `parse` when a review tool needs the statement order and the exact location of a declaration. Each node has a `kind` discriminator. Check it before accessing fields that belong to a specific statement.

```js
import { parse, generate } from "sql-ddl-kit";

const target = { dialect: "postgresql", version: "19" };
const sql = "CREATE TABLE book_prices (id bigint, amount numeric(9,2) NOT NULL);";
const ast = parse(sql, target);
const table = ast[0];
if (table.kind !== "CreateTable") throw new Error("Expected a table");
const amount = table.columns[1];
const rendered = generate(ast, target);

console.log(JSON.stringify({
  source: sql.slice(amount.start.offset, amount.end.offset),
  roundTrip: parse(rendered, target)[0].kind
}));
```

```json
{
  "source": "amount numeric(9,2) NOT NULL",
  "roundTrip": "CreateTable"
}
```

## Positions and errors

`tokenize(sql, target)` returns the lexical tokens. A source span uses zero-based UTF-16 offsets and an exclusive end, so it works with JavaScript `slice`. Line and column numbers start at one. Use the original input when highlighting source. Regeneration can change whitespace, quoting and comments.

```js
import { parse, SqlSyntaxError } from "sql-ddl-kit";

try {
  parse("create table books (", { dialect: "postgresql", version: "19" });
} catch (error) {
  if (!(error instanceof SqlSyntaxError)) throw error;
  console.log(JSON.stringify(error.position)); // => { "offset": 20, "line": 1, "column": 21 }
}
```

For user-supplied input, configure `maxInputLength` in UTF-16 code units and `maxTokens` across the entire input. SQL defaults to 16,777,216 UTF-16 code units and 1,000,000 tokens. Standalone JSON paths default to 1,048,576 code units and 524,288 tokens. Raise the limits explicitly for larger trusted inputs. See the [security policy](../SECURITY.md) for isolation guidance. Generate SQL only from trusted inputs and trees, and verify the result on the target server.

[All guides](README.md) · [Replay migrations](migrations.md)
