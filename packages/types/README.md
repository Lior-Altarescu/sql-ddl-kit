![SQL DDL Kit shared TypeScript declarations](https://lior-altarescu.github.io/sql-ddl-kit/guides/assets/types.svg)

# sql-ddl-kit-types

[![sql-ddl-kit-types on npm](https://img.shields.io/npm/v/sql-ddl-kit-types?label=npm)](https://www.npmjs.com/package/sql-ddl-kit-types)

[Playground](https://lior-altarescu.github.io/sql-ddl-kit/#playground) · [Guides](https://lior-altarescu.github.io/sql-ddl-kit/guides/) · [Compatibility](https://lior-altarescu.github.io/sql-ddl-kit/guides/compatibility.html)

Share database settings, parsed statements and schema models across TypeScript tools. This package contains declarations only, with no runtime JavaScript or dependencies.

```sh
npm install --save-dev sql-ddl-kit-types
```

Use `import type` for declarations. If consumers need these declarations in your published library, install the package as a regular dependency.

## Check a database target at compile time

A typed configuration keeps a PostgreSQL version paired with the right dialect. Change the version to `"8.4"` in your editor to see TypeScript reject the mismatch.

```ts
import type { DatabaseConfig } from "sql-ddl-kit-types";

const target = {
  dialect: "postgresql",
  version: "18"
} satisfies DatabaseConfig;

console.log(target.dialect, target.version); // => postgresql 18
```

## Build a plugin that lists tables

Install the runtime with `npm install sql-ddl-kit`. The plugin below reads the final table list after replaying a migration. The type checker verifies the plugin interface and the method available on the configured kit.

```ts
import { DDLKit } from "sql-ddl-kit";
import type { DDLKitPlugin, Schema } from "sql-ddl-kit-types";

const inventory = {
  name: "inventory",
  install(context) {
    return {
      tableNames(input: string | Schema) {
        return context.schema(input).tables.map(table => table.name.join("."));
      }
    };
  }
} satisfies DDLKitPlugin;

const kit = new DDLKit({ dialect: "mysql", version: "8.4" }).use(inventory);
const sql = "CREATE TABLE authors(id INT); CREATE TABLE books(id INT);";
console.log(kit.tableNames(sql).join(", ")); // => authors, books
```

Run either example with Node.js 22+ and TypeScript installed. Save it as `example.mts`, compile with `npx tsc --strict --module NodeNext --target ES2022 example.mts`, then run `node example.mjs`.

## Shared contracts

| Type | Purpose |
| --- | --- |
| `DatabaseConfig` | Configure MySQL 8.4, 9.7, 26.7, 26.10 or PostgreSQL 18, 19 |
| `Statement`, `Column` | Inspect a parsed definition |
| `Schema`, `DependencyGraph` | Work with tables, relationships and dependencies |
| `DDLKitPlugin`, `PluginContext` | Extend a configured instance |

Types disappear at runtime. Validate untrusted configuration before using it. Register plugins before preparing models and reuse each model with the kit that created it.

[Core](https://www.npmjs.com/package/sql-ddl-kit) re-exports the shared declarations. Import operation-specific results from [Diff](https://www.npmjs.com/package/sql-ddl-kit-diff) or [JSON Schema](https://www.npmjs.com/package/sql-ddl-kit-json-schema).

[Integration example](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/examples/review.mjs) · [Compatibility](https://lior-altarescu.github.io/sql-ddl-kit/guides/compatibility.html)

[Upgrade to 1.0 and review compatibility](https://lior-altarescu.github.io/sql-ddl-kit/guides/migration-1.html)
