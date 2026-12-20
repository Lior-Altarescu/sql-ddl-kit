![SQL DDL Kit JSON Schema generator](https://raw.githubusercontent.com/Lior-Altarescu/sql-ddl-kit/main/docs/assets/json-schema.svg)

# sql-ddl-kit-json-schema

Generate JSON Schema Draft 2020-12 or Draft 7 from MySQL or PostgreSQL DDL. Choose `select` for a row, `insert` for a create request or `update` for a patch.

```sh
npm install sql-ddl-kit-json-schema
```

Create one generator per database configuration. The generator uses the column names in the supplied SQL as property names. A changed property name does not migrate existing JSON editions. Pass raw SQL to `generate(sql)` for read schemas or choose a different mode per call.

## MySQL insert schema

The database fills the primary key and computes a hash from a JSON path. An insert request only needs the metadata. A JSON path in a generated expression does not make that key mandatory in the payload. Add a request constraint if every document must include a path.

```js
import { JSONSchemaGenerator } from "sql-ddl-kit-json-schema";

const sql = `
  CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    metadata JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(metadata ->> '$.path'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );
`;

const generator = new JSONSchemaGenerator({ dialect: "mysql", version: "8.4" });
const result = generator.generate(sql, { mode: "insert" });

console.log(JSON.stringify(result.schemas.editions));
```

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "editionsInsert",
  "type": "object",
  "properties": { "metadata": true },
  "additionalProperties": false,
  "required": ["metadata"]
}
```

The boolean schema `true` accepts every JSON value, including JSON null. The key must exist. Map JSON null to the JSON literal in the database driver if the SQL column forbids SQL NULL. Accessing `$.path` does not require the stored document to contain that property.

If you already use `sql-ddl-kit`, register the `jsonSchema` plugin on your kit and reuse prepared models with `kit.jsonSchema(model, { mode: "insert" })`. See the [review example](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/examples/review.mjs) for a shared workflow. The `generateJsonSchema(sql, options)` function also remains available.

<details>
<summary>Validate an insert with Ajv</summary>

## Validate an insert with Ajv

Install the optional validator with `npm install ajv@8`. Append this code to the MySQL example above. Compile once at startup and reuse the validator for each request.

```js
import Ajv2020 from "ajv/dist/2020.js";

const validate = new Ajv2020().compile(result.schemas.editions);
console.log(validate({ metadata: { path: "/reports/q1" } })); // true
console.log(validate({})); // false — metadata is required
console.log(validate({ metadata: {}, edition_code: "manual" })); // false — generated column
console.log(validate.errors?.[0]?.keyword); // additionalProperties
```

An empty metadata object also passes. If your API requires a string at `metadata.path`, add that rule to the metadata schema before compiling. The database still enforces unique indexes and foreign keys.

</details>

<details>
<summary>PostgreSQL · Generate schemas after migrations</summary>

## PostgreSQL migrations

Reuse an existing sql-ddl-kit model by calling `fromSchema` with the same dialect, version and catalog settings. This example applies a migration before generating a schema.

```js
import { buildSchema } from "sql-ddl-kit";
import { fromSchema } from "sql-ddl-kit-json-schema";

const config = { dialect: "postgresql", version: "19" };
const db = buildSchema(`
  CREATE TYPE status AS ENUM ('draft', 'live');
  CREATE TABLE posts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title VARCHAR(120) NOT NULL,
    state status NOT NULL DEFAULT 'draft',
    tags TEXT[] NOT NULL,
    metadata JSONB
  );
  ALTER TABLE posts ADD COLUMN rating INT CHECK (rating BETWEEN 1 AND 5);
`, config);
const result = fromSchema(db, { ...config, mode: "insert" });
console.log(JSON.stringify(result.schemas.posts));
```

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "postsInsert",
  "type": "object",
  "properties": {
    "title": { "type": "string", "maxLength": 120 },
    "state": { "enum": ["draft", "live"], "default": "draft" },
    "tags": { "type": "array", "items": { "type": ["string", "null"] } },
    "metadata": true,
    "rating": { "type": ["integer", "null"], "minimum": 1, "maximum": 5 }
  },
  "additionalProperties": false,
  "required": ["title", "tags"]
}
```

</details>

<details>
<summary>Reuse a configured parser</summary>

## Reuse a configured parser

Version 0.3.x uses core 0.3.x. Register `jsonSchema` once and pass either SQL or a model from that instance. Import `Schema` and `DatabaseConfig` from core or [sql-ddl-kit-types](https://www.npmjs.com/package/sql-ddl-kit-types). The generator exports its own result and conversion options.

| Mode | Use it for |
| --- | --- |
| `select` | A complete database row, including generated values |
| `insert` | A create request that lets the database populate generated columns |
| `update` | A partial change containing writable fields |

```js
import { DDLKit } from "sql-ddl-kit";
import { jsonSchema } from "sql-ddl-kit-json-schema";
const kit = new DDLKit({ dialect: "postgresql", version: "18" }).use(jsonSchema);
const model = kit.buildSchema("CREATE TABLE users(id INT PRIMARY KEY);");
console.log(JSON.stringify(Object.keys(kit.jsonSchema(model).schemas)));
```

```json
["users"]
```

With the diff plugin also registered, the same model can contain routines, grants and policies. The generator produces editions for table rows. It includes inherited columns in supported PostgreSQL child tables. Authorization rules and stored procedures are outside JSON Schema validation.

</details>

## Inspect generated columns

Set `includeGeneratedExpressions: true` to include the original expression and its direct inputs on read schemas. The default omits SQL. Insert and update schemas still exclude generated columns.

```js
import { generateJsonSchema } from "sql-ddl-kit-json-schema";

const { schemas } = generateJsonSchema(
  `CREATE TABLE books (
    subtotal INT, tax INT,
    total INT GENERATED ALWAYS AS (subtotal + tax) STORED
  )`,
  { dialect: "postgresql", version: "18", includeGeneratedExpressions: true }
);
console.log(JSON.stringify(schemas.books.properties.total["x-sql-generated"]));
```

```json
{
  "sourceSql": "subtotal + tax",
  "storage": "stored",
  "dependencies": ["subtotal", "tax"]
}
```

`sourceSql` preserves the original DDL expression, including literals. Review it before sharing schemas. A migration can rename a column, so `dependencies` uses the current column names. Omitted storage appears as `null`. Strict Ajv users can register the annotation with `ajv.addKeyword("x-sql-generated")` before compiling. JSON Schema does not evaluate SQL.

## Choose the operation

| Mode | Required properties | Writable fields |
|---|---|---|
| `select` (default) | Every declared column, including invisible columns | Generated fields carry a readOnly annotation |
| `insert` | Non-null fields without a default or identity | Ordinary columns, including manually assigned primary keys |
| `update` | At least one property | Ordinary non-key columns |

All modes reject additional properties. The write modes exclude computed columns and omit identities by default. Set `includeIdentity: true` if the application supplies identities explicitly. The server may require special syntax to override an identity. Updates still exclude primary keys. These policies describe application payloads. An SQL driver may apply different coercion or projection rules.

<details>
<summary>Options and limits</summary>

## Options

Pass a database config and any of these settings to either entry point.

| Option | Values and behavior |
|---|---|
| `draft` | `"2020-12"` by default or `"7"` |
| `relationships` | `"flat"` or `"nested"` for optional joined objects in select mode |
| `jsonColumns` | `"permissive"`, `"inferred"` for optional path hints, or `"explicit"` to require overrides for scalar JSON fields |
| `overrides` | Column schemas keyed by qualified table and column, e.g. `"app.users.profile"` |
| `typeMappings` | JSON schemas keyed by SQL type, including custom extension names |
| `serialization.bigint` | `"string"` (exact) or `"integer"` |
| `serialization.decimal` | `"string"` (exact) or `"number"` |
| `serialization.binary` | `"base64"` or `"hex"` |
| `serialization.tinyint1` | `"integer"` or `"boolean"` for compatible MySQL flags |
| `serialization.dates` | `"iso"` or `"string"` |

A nested relationship from `user_id` appears as `user`. Other foreign keys use the referenced table name. Each root contains reachable definitions and can be compiled independently, including recursive references. When two joins compete for a name, both are omitted and reported as `UNRESOLVED_RELATIONSHIP`. The flat keys remain available. Resolve the ambiguity using the returned relationship metadata.

## Adversarial inputs

- Inferred JSON hints retain at most 32 levels and 256 distinct properties per column. A `JSON_HINT_LIMIT` warning identifies a truncated hint. This does not impose either limit on the input JSON. An explicit override still takes precedence.
- A nested schema needing more than 128 distinct referenced tables falls back to its flat form with a `RELATIONSHIP_LIMIT` warning. This bounds recursive expansion in downstream validators. The original foreign keys remain in `relationships`.
- For names inherited from JavaScript's Object prototype, such as `constructor` and `__proto__`, inspect `patternProperties` and `allOf` as well as `properties` and `required`. The generated schema checks actual keys, even if an omitted name would otherwise resolve to an inherited property.
- A column override that matches two different dotted SQL names raises an error. Rename one of the projected fields or generate the schemas separately.
- Use the default string representation for 64-bit integers and exact decimals. Numeric opt-ins can lose precision before the validator sees a value. Ranges cannot model every database rounding rule.

</details>

## Validation and limitations

Use Ajv 8 with the matching draft and ajv-formats for date, time and UUID validation. Set the driver to return the chosen wire representation. Decimal strings use a decimal point and no exponent. MySQL SET uses a unique string array. Numeric vectors use arrays, with a maximum length for MySQL and an exact length for pgvector. Unsupported extension types fall back to an open schema and emit a warning.

The result includes `schemas` keyed by qualified table name, `diagnostics`, `keys`, `indexes`, `implicitIndexes` and `relationships`. Inspect diagnostics before exposing a schema as an API contract. Default values are annotations. Computed defaults remain in the database. SQL syntax errors are thrown by the core library.

The translator covers selected single-field CHECKs including bounds, BETWEEN, PostgreSQL BETWEEN SYMMETRIC, membership and character length. Cross-field comparisons, uniqueness, foreign keys, collation semantics and server-specific coercion still need database enforcement. Inferred JSON hints cover simple property chains. Provide trusted overrides for required nested fields and custom serialization. As with any generated schema, inspect untrusted input and constrain SQL size and token counts before compiling it.
