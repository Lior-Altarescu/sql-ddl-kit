# Analyze PostgreSQL extension types offline

There are three ways to describe the target. Choose the smallest source of metadata that matches your server.

| Situation | Input |
| --- | --- |
| The migration creates a known extension | Include its `CREATE EXTENSION` statement |
| An existing server has a known extension | Set `extensions` on the PostgreSQL target |
| Visibility, overloads or custom types matter | Export a catalog, or provide trusted metadata in `plugins` |

## Read a pgvector table and its indexes

```js
import { buildSchema } from "sql-ddl-kit";

const schema = buildSchema(`
  CREATE TABLE book_passages (embedding vector(1536), attrs jsonb);
  CREATE INDEX by_distance ON book_passages USING hnsw
    (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
  CREATE INDEX by_metadata ON book_passages USING gin (attrs jsonb_path_ops);
`, { dialect: "postgresql", version: "19", extensions: ["vector"] });

console.log(JSON.stringify(schema.indexes.map(i => ({
  name: i.name[0], method: i.method
}))));
```

```json
[
  { "name": "by_distance", "method": "hnsw" },
  { "name": "by_metadata", "method": "gin" }
]
```

This reads the declarations. PostgreSQL and the extension enforce operator class compatibility, index size and option values. The library never installs an extension on a server.

## Capture an existing catalog

For a local npm installation, configure `psql` with the application's role and search path. Run the following in a project that has installed SQL DDL Kit. The CLI uses libpq connection settings.

```sh
./node_modules/.bin/ddl-pg-catalog > postgres.catalog.json
```

To inspect the query without connecting, add `--sql`. With an existing Node client, `discoverPostgresCatalog(client)` accepts a client with an async `query(sql)` method. The caller owns the connection.

This offline example reads the [sample PostgreSQL 19 export](../packages/core/examples/postgres-19.catalog.json) from the repository root. Replace the path with your own manifest in an installed project.

```js
import { readFileSync } from "node:fs";
import { postgresTarget, validateSchema } from "sql-ddl-kit";

const path = "packages/core/examples/postgres-19.catalog.json";
const target = postgresTarget(JSON.parse(readFileSync(path, "utf8")));
const report = validateSchema(`
  CREATE TABLE books (
    embedding vector(1536), title citext, attrs hstore,
    dims integer GENERATED ALWAYS AS (vector_dims(embedding)) STORED
  )
`, target);

console.log(JSON.stringify({
  valid: report.valid, types: report.columns.map(column => column.type)
}));
// => { "valid": true, "types": ["vector", "citext", "hstore", "integer"] }
```

Store manifests privately. Object names, defaults and constraint literals can be sensitive. Refresh after changes to installed extensions, visibility, locales or server version. Core signatures come from the matching major version bundled with the package.

## Describe custom types

For environments without discovery access, the [plugin interface](../packages/core/src/dialects/settings.ts) accepts types, positional modifiers, functions, binary operators and casts. Registration is local to a target. Supply accurate signatures and use the [postal type fixture](../packages/core/test/postal.js) as a starting point. Unknown modifier handlers can produce `UNKNOWN_TYPE_MODIFIER` warnings.

[All guides](README.md) · [Catalog resolution](dialect-reference.md#postgresql-catalog-resolution) · [PostgreSQL](postgresql.md)
