![SQL DDL Kit JSON Schema generator](https://lior-altarescu.github.io/sql-ddl-kit/guides/assets/json-schema.svg)

# sql-ddl-kit-json-schema

[![sql-ddl-kit-json-schema on npm](https://img.shields.io/npm/v/sql-ddl-kit-json-schema?label=npm)](https://www.npmjs.com/package/sql-ddl-kit-json-schema)

[Playground](https://lior-altarescu.github.io/sql-ddl-kit/#playground) · [Guides](https://lior-altarescu.github.io/sql-ddl-kit/guides/) · [Conversion guide](https://lior-altarescu.github.io/sql-ddl-kit/guides/row-schemas.html)

Generate JSON Schema Draft 2020-12 or Draft 7 from MySQL or PostgreSQL DDL. Each table becomes a schema for a complete row.

```sh
npm install sql-ddl-kit-json-schema
```

Use Node.js 22+ and ESM. Save each example as `example.mjs` and run `node example.mjs`.

## Turn a table into a row contract

An author export must include both fields, and its email column holds up to 120 characters. Read those rules from the DDL instead of maintaining a second list of fields.

```js
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const ddl = "CREATE TABLE authors(id INT PRIMARY KEY, email VARCHAR(120) NOT NULL);";
const { schemas } = generateJsonSchema(ddl, { dialect: "postgresql", version: "18" });
const row = schemas.authors;
console.log(JSON.stringify({ required: row.required, email: row.properties.email }));
```

```json
{
  "required": ["id", "email"],
  "email": { "type": "string", "maxLength": 120 }
}
```

The column name alone says nothing about email syntax. Add application rules separately.

## Validate an export with Ajv

Install the optional validator with `npm install ajv@8`. A nullable field can contain `null`, but a complete row still includes the field.

```js
import Ajv2020 from "ajv/dist/2020.js";
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const { schemas } = generateJsonSchema(
  "CREATE TABLE authors(id INT PRIMARY KEY, email TEXT);",
  { dialect: "mysql", version: "8.4" }
);
const validate = new Ajv2020().compile(schemas.authors);
const complete = validate({ id: 7, email: null });
const missing = validate({ id: 7 });
console.log(JSON.stringify({ complete, missing, reason: validate.errors[0].keyword }));
// => { "complete": true, "missing": false, "reason": "required" }
```

## Preserve exact values

By default, serialize large integers and exact decimals as strings. Configure your database driver to preserve precision before the values reach JavaScript.

```js
import { JSONSchemaGenerator } from "sql-ddl-kit-json-schema";

const generator = new JSONSchemaGenerator({ dialect: "mysql", version: "8.4" });
const { schemas } = generator.generate(
  "CREATE TABLE books(id BIGINT PRIMARY KEY, total DECIMAL(12,2) NOT NULL);"
);
const fields = schemas.books.properties;
console.log(JSON.stringify({ id: fields.id.type, total: fields.total.type }));
// => { "id": "string", "total": "string" }
```

## Follow a migration

Generate a fresh schema from the resulting table after applying the supplied DDL in memory.

```js
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const { schemas } = generateJsonSchema(`
  CREATE TABLE authors(id INT PRIMARY KEY);
  ALTER TABLE authors ADD COLUMN email TEXT;
`, { dialect: "postgresql", version: "18" });
console.log(JSON.stringify(schemas.authors.properties.email));
// => { "type": ["string", "null"] }
```

## Supported databases and limits

MySQL 8.4, 9.7, 26.7 and 26.10 · PostgreSQL 18 and 19. Complete rows include identity, defaulted and generated columns. Define a separate schema for partial updates. Inspect `diagnostics` for conversion limits. The database still enforces unique indexes, foreign keys and constraints that depend on other rows.

[Conversion options and limits](https://lior-altarescu.github.io/sql-ddl-kit/guides/row-schemas.html) · [Core parser](https://www.npmjs.com/package/sql-ddl-kit) · [Migration previews](https://www.npmjs.com/package/sql-ddl-kit-diff) · [Shared types](https://www.npmjs.com/package/sql-ddl-kit-types)

[Upgrade to 1.0 and review compatibility](https://lior-altarescu.github.io/sql-ddl-kit/guides/migration-1.html)
