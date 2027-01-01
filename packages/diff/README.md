![SQL DDL Kit schema diff](https://lior-altarescu.github.io/sql-ddl-kit/guides/assets/diff.svg)

# sql-ddl-kit-diff

[![sql-ddl-kit-diff on npm](https://img.shields.io/npm/v/sql-ddl-kit-diff?label=npm)](https://www.npmjs.com/package/sql-ddl-kit-diff)

[Package guide](https://lior-altarescu.github.io/sql-ddl-kit/sql-schema-diff/) · [Playground](https://lior-altarescu.github.io/sql-ddl-kit/#playground) · [Guides](https://lior-altarescu.github.io/sql-ddl-kit/guides/) · [Migration guide](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html)

Compare two MySQL or PostgreSQL schemas before deployment. Preview SQL, flag possible data loss and inspect rollback options. The planner leaves execution to you.

```sh
npm install sql-ddl-kit-diff
```

Use Node.js 22+ and ES modules. Save each example as `example.mjs` and run `node example.mjs`. These examples work offline.

## Add case-insensitive email lookup

The desired schema adds an expression index. The preview shows the SQL needed to move from the current schema to the desired one.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const current = "CREATE TABLE authors(id INT PRIMARY KEY, email TEXT NOT NULL);";
const desired = current + " CREATE INDEX email_search ON authors(lower(email));";
const plan = diffSchemas(current, desired, { dialect: "postgresql", version: "18" });
console.log(plan.sql); // => CREATE INDEX "email_search" ON "authors" (lower("email"));
```

A regular PostgreSQL index build can block writes. Inspect `plan.risk.changes` and review the expected locks before scheduling it.

## Add two MySQL columns in one statement

The diff planner groups compatible changes by default on MySQL 8.4, 9.7, 26.7 and 26.10.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const current = "CREATE TABLE books(id INT PRIMARY KEY);";
const desired = "CREATE TABLE books(id INT PRIMARY KEY, pages INT, rating INT);";
const target = { dialect: "mysql", version: "9.7" };
console.log(diffSchemas(current, desired, target).sql); // => ALTER TABLE `books` ADD COLUMN `pages` INT, ADD COLUMN `rating` INT;
```

Pass `{ combineCompatibleAlters: false }` as the fourth argument to `diffSchemas` to keep these additions separate. Grouping only applies to [supported adjacent changes](https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/docs/schema-diff.md) on the same table. PostgreSQL output is unchanged.

## Protect existing data during a rename

If you replace `email` with `email_address`, matching by name produces a drop and an addition. That would discard stored addresses. After confirming the intent, supply an explicit mapping.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const current = "CREATE TABLE authors(id INT PRIMARY KEY, email TEXT NOT NULL);";
const desired = current.replace("email", "email_address");
const target = { dialect: "postgresql", version: "18" };
const renames = [
  { object: "column", table: ["authors"], from: "email", to: "email_address" }
];

console.log(diffSchemas(current, desired, target, { renames }).sql); // => ALTER TABLE "authors" RENAME COLUMN "email" TO "email_address";
```

## Avoid a repeated MySQL migration

MySQL can quote numeric defaults in stored definitions. For an integer column, the two spellings below describe the same default.

```js
import { diffSchemas } from "sql-ddl-kit-diff";

const stored = "CREATE TABLE book_stock(quantity INT NOT NULL DEFAULT '0');";
const requested = "CREATE TABLE book_stock(quantity INT NOT NULL DEFAULT 0);";
const plan = diffSchemas(stored, requested, { dialect: "mysql", version: "8.4" });
console.log(JSON.stringify({ identical: plan.identical, sql: plan.sql })); // => { "identical": true, "sql": "" }
```

Check `identical` before treating empty SQL as a match. A change needing manual review can also produce empty SQL.

## Review a deployment

- [Read a plan](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html#read-a-plan) and inspect rollback guidance. A reverse migration cannot recover discarded data.
- [Check existing rows](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html#check-existing-rows-before-a-migration) for conflicts before tightening constraints.
- [Compare a live catalog](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html#catalog-snapshots) through a dedicated read-only connection. Keep snapshots private.
- [Review MySQL defaults and stored programs](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html#mysql-migration-review) or [PostgreSQL sequences, triggers and policies](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html#postgresql-18-and-19-catalog-comparison).

## Supported databases and limits

MySQL 8.4, 9.7, 26.7 and 26.10 · PostgreSQL 18 and 19. Compare schemas for the same target. Offline analysis cannot predict actual lock duration or validate existing data. Unsupported changes may require manual review.

[Full migration guide](https://lior-altarescu.github.io/sql-ddl-kit/guides/schema-diff.html) · [Core parser](https://www.npmjs.com/package/sql-ddl-kit) · [JSON Schema](https://www.npmjs.com/package/sql-ddl-kit-json-schema) · [TypeScript contracts](https://www.npmjs.com/package/sql-ddl-kit-types)
