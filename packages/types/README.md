![SQL DDL Kit shared TypeScript declarations](https://raw.githubusercontent.com/Lior-Altarescu/sql-ddl-kit/main/docs/assets/types.svg)

# sql-ddl-kit-types

Shared TypeScript declarations for MySQL and PostgreSQL schema tools. Use the same types for database settings, parsed statements, schema models and plugins across SQL DDL Kit.

**Declarations only** · MIT · No runtime JavaScript · No dependencies

## Install

```sh
npm install --save-dev sql-ddl-kit-types
```

Use `import type` so TypeScript removes the import from the emitted JavaScript. If your library exposes these types in its published declarations, install the package as a regular dependency so consumers can resolve them.

## Keep dialects and versions together

```ts
import type { DatabaseConfig, Schema } from "sql-ddl-kit-types";

export const mysql = {
  dialect: "mysql",
  version: "8.4"
} satisfies DatabaseConfig;

export const postgres = {
  dialect: "postgresql",
  version: "18",
  extensions: ["pgcrypto"]
} satisfies DatabaseConfig;

export function summarize(schema: Schema) {
  return {
    tables: schema.tables.length,
    indexes: schema.indexes.length,
    foreignKeys: schema.relationships.length
  };
}
```

TypeScript checks the version against the dialect. For example, pairing MySQL with PostgreSQL version `"18"` fails at compile time. The `extensions` setting describes installed PostgreSQL capabilities for offline analysis.

<details>
<summary>Create a plugin that counts tables</summary>

## Write a plugin

```ts
import type { DDLKitPlugin, Schema } from "sql-ddl-kit-types";

export const statistics = {
  name: "statistics",
  install(context) {
    return {
      countTables(input: string | Schema) {
        return context.schema(input).tables.length;
      }
    };
  }
} satisfies DDLKitPlugin;
```

With [sql-ddl-kit](https://www.npmjs.com/package/sql-ddl-kit) 0.2.x, register the plugin on a configured instance.

```ts
import { DDLKit } from "sql-ddl-kit";
import { statistics } from "./statistics.js";

const kit = new DDLKit({ dialect: "mysql", version: "8.4" }).use(statistics);
const schema = kit.buildSchema("CREATE TABLE documents(id INT PRIMARY KEY);");
console.log(kit.countTables(schema)); // 1
```

`context.schema(input)` parses SQL or checks that a prepared model belongs to this instance. Register adapters before preparing a model. An adapter may provide `prepareSchema(sql, config)` and return a fresh schema or return `undefined` to let the next adapter handle it. The instance freezes prepared models. Treat original SQL and extended definitions as sensitive.

</details>

## Which types belong here?

| Contract | Purpose |
| --- | --- |
| `DatabaseConfig`, `MySQLConfig`, `PostgreSQLConfig` | Dialect, version and session settings |
| `Statement`, `Table`, `Column` | Parsed DDL and table definitions |
| `Schema`, `DependencyGraph` | Replayed tables, relationships and dependencies |
| `DDLKitPlugin`, `PluginContext` | Add methods to a configured instance |

Core 0.2.x re-exports the shared declarations. Import operation-specific options and results from the JSON Schema or diff package.

[Source repository](https://github.com/Lior-Altarescu/sql-ddl-kit) · [Report an issue](https://github.com/Lior-Altarescu/sql-ddl-kit/issues)
