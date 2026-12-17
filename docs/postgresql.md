# Resolve PostgreSQL objects and domains

Choose PostgreSQL `18` or `19`. Use qualified identifier arrays for objects outside the default schema. With an exported catalog, match the role, search path and server major version used by the application.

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
