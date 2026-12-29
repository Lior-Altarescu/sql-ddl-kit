# SQL DDL Kit for PostgreSQL

Choose PostgreSQL `18` or `19`. Use qualified identifier arrays for objects outside the default schema. With an exported catalog, match the role, search path and server major version used by the application.

## Add an order status

Use the same package commands and APIs as the [MySQL](mysql.md) walkthrough. The database configuration and SQL follow PostgreSQL conventions. Here the database generates the order ID and the new column allows existing rows to keep a null status.

```sh
npm install sql-ddl-kit sql-ddl-kit-diff sql-ddl-kit-json-schema
```

```js
import { buildSchema } from "sql-ddl-kit";
import { diffSchemas } from "sql-ddl-kit-diff";
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const target = { dialect: "postgresql", version: "18" };
const before = "CREATE TABLE books (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY);";
const after = before.replace("PRIMARY KEY", "PRIMARY KEY, status VARCHAR(12)");

const books = buildSchema(after, target).getTable("books");
console.log(books.columns.map(c => c.name).join(", "));
console.log(diffSchemas(before, after, target).sql);
console.log(generateJsonSchema(after, target).schemas.books.required.join(", "));
```

```text
id, status
ALTER TABLE "books" ADD COLUMN "status" VARCHAR(12);
id, status
```

The first line lists the columns after the change. The last lists the properties required in an exported row. A complete row includes `status` even when its value is `null`.

## What to check by package

| Package | PostgreSQL considerations |
| --- | --- |
| [Core](../packages/core/README.md) | Match the search path, domains and [installed extensions](extensions.md) when resolving names. |
| [Diff](schema-diff.md#postgresql-18-and-19-catalog-comparison) | Review identity settings separately from live counters. Use `introspectPostgresCatalog` to include triggers, routine signatures, policies and grants. |
| [JSON Schema](row-schemas.md#postgresql-migrations) | Include generated and identity fields in a complete row. Verify numeric precision and any custom type mappings. |
| [Types](../packages/types/README.md) | Use `PostgreSQLConfig` for PostgreSQL-specific settings and catalog information. |

## Separate a valid definition from a valid value

PostgreSQL can accept a column declaration even when a subsequent insert using its default would violate a domain check. Validate the declaration, then inspect the value independently.

```js
import { validateSchema, checkDomainValue } from "sql-ddl-kit";

const result = validateSchema(`
  CREATE DOMAIN positive AS integer NOT NULL
    CONSTRAINT above_zero CHECK (VALUE > 0);
  CREATE TABLE books (quantity positive DEFAULT 0);
`, { dialect: "postgresql", version: "19" });

const domain = result.columns[0].domain;
console.log(JSON.stringify({
  declaration: result.valid,
  risks: result.expressions[0].risks,
  value: checkDomainValue(domain, 0)
}));
```

```json
{
  "declaration": true,
  "risks": ["domain-violation:above_zero"],
  "value": { "valid": false, "violations": ["above_zero"], "unresolved": [] }
}
```

Pass a scalar already converted to the domain's base type. Inspect `unresolved` for checks that need server evaluation. SQL NULL passes a CHECK unless the expression evaluates to false. Domain nullability is checked separately.

## Match name resolution

Use `schema.getTable(["sales", "books"])` for an explicit relation lookup. Literal `SET search_path` changes affect relation replay. For catalog types and functions the exported visibility remains in force. Export a fresh manifest when changing role or search path.

For string handling use `encoding`, `collation` and `standardConformingStrings`. Literal changes to `standard_conforming_strings` affect subsequent parsing. Supply host-specific collations through `collations` or an offline manifest.

For partitioned tables, `ALTER TABLE ONLY` suppresses propagation to child partitions during replay. Verify that PostgreSQL permits the specific operation on the parent alone.

## Identity columns

The parser checks options in `GENERATED ALWAYS AS IDENTITY (START WITH 10 INCREMENT BY 5)` and preserves the option text for regeneration. Separate options with spaces. Repeated options, a zero increment and nonpositive cache sizes raise `SqlSyntaxError`. PostgreSQL still decides whether the sequence bounds fit the column type and whether the sequence name is available.

[All guides](README.md) · [Extensions](extensions.md) · [Domain and modifier details](dialect-reference.md#domains-and-type-modifiers)
