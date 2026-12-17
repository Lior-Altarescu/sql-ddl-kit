import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parse, buildSchema } from "sql-ddl-kit";

const require = createRequire(import.meta.url);
const { Parser } = require("node-sql-parser");
const { Parser: Converter } = require("sql-ddl-to-json-schema");
const pg = require("pgsql-ast-parser");
const mysql = { dialect: "mysql", version: "26.10" };
const postgres = { dialect: "postgresql", version: "19" };

const users =
  "CREATE TABLE users (id INT PRIMARY KEY, name VARCHAR(80) NOT NULL);";
const json = "CREATE TABLE events (id INT PRIMARY KEY, data JSON NOT NULL);";
const editions = `CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    metadata JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
        SHA2(LOWER(metadata ->> '$.path'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
);`;
const events =
  "CREATE TABLE events (id bigint PRIMARY KEY, payload jsonb NOT NULL);";
const migration = `${events}
  ALTER TABLE events ADD COLUMN kind text
    GENERATED ALWAYS AS (payload ->> 'kind') STORED;
  CREATE INDEX events_kind_idx ON events (kind);`;
const select = "SELECT payload ->> 'kind' AS kind FROM events;";

function result(run, count) {
  try {
    const statements = run();
    assert.equal(statements.length, count);
    return "Parsed";
  } catch (error) {
    if (
      error.name === "SqlSyntaxError" ||
      error.name === "SyntaxError" ||
      /^Syntax error at line/.test(error.message)
    )
      return "Rejected";
    throw error;
  }
}

const { dependencies } = require("./package.json");
const rows = [];
for (const [label, target, sql, count] of [
  ["MySQL · basic table", mysql, users, 1],
  ["MySQL · JSON column", mysql, json, 1],
  ["MySQL · indexed JSON hash", mysql, editions, 1],
  ["PostgreSQL · JSONB column", postgres, events, 1],
  ["PostgreSQL · three-statement migration", postgres, migration, 3],
  ["PostgreSQL · JSONB query", postgres, select, 1],
]) {
  const cells = [
    label,
    result(() => parse(sql, target), count),
    result(() => new Parser().astify(sql, { database: target.dialect }), count),
    target === mysql
      ? result(() => new Converter("mysql").feed(sql).results.def, count)
      : "—",
    target === postgres ? result(() => pg.parse(sql), count) : "—",
  ];
  rows.push("| " + cells.join(" | ") + " |");
}
console.log(rows.join("\n"));
const guide = readFileSync("comparison.md", "utf8");
const tableRows = guide.split("\n").filter((line) => line.startsWith("|"));
const header = tableRows[0].split("|").slice(2, -1);
for (const [index, name] of [
  "sql-ddl-kit",
  "node-sql-parser",
  "sql-ddl-to-json-schema",
  "pgsql-ast-parser",
].entries()) {
  assert(
    header[index].trim().endsWith(" " + dependencies[name]),
    "Update the documented version of " + name,
  );
}
const cells = (line) => line.split("|").map((part) => part.trim());
assert.deepEqual(
  tableRows.slice(2).map(cells),
  rows.map(cells),
  "The documented comparison differs from the observed results",
);

// Check what survives parsing, in addition to counting statements.
const graph = buildSchema(editions, mysql).dependencyGraph;
assert.deepEqual(
  graph
    .dependentsOf(graph.column("editions", "metadata").id)
    .map((n) => n.name),
  ["$.path", "LOWER", "SHA2", "edition_code", "idx_edition_code"],
);
const [table] = new Parser().astify(editions, { database: "mysql" });
const [, , hash, index] = table.create_definitions;
const sha = hash.generated.expr;
const [lower, width] = sha.args.value;
const extract = lower.args.value[0];
assert.deepEqual(
  [
    sha.name.name[0].value,
    lower.name.name[0].value,
    extract.left.column,
    extract.operator,
    extract.right.value,
    width.value,
    hash.generated.storage_type,
    index.index,
    index.definition[0].column,
  ],
  [
    "SHA2",
    "LOWER",
    "metadata",
    "->>",
    "$.path",
    256,
    "virtual",
    "idx_edition_code",
    "edition_code",
  ],
);
const converter = new Converter("mysql").feed(users);
const [schema] = converter.toJsonSchemaArray(
  {},
  converter.toCompactJson(converter.results),
);
assert.match(schema.$schema, /draft-07/);
assert.equal(schema.definitions.name.maxLength, 80);
assert(schema.required.includes("name"));
const model = buildSchema(migration, postgres);
assert.deepEqual(
  model.getTable("events").columns.map((c) => c.name),
  ["id", "payload", "kind"],
);
assert.equal(model.indexes[0].name[0], "events_kind_idx");
const [, alter] = pg.parse(migration);
const [generated] = alter.changes[0].column.constraints;
assert.equal(generated.stored, true);
assert.equal(generated.expression.member, "kind");
assert.equal(
  pg.parse(pg.toSql.statement(pg.parse(select)[0]))[0].type,
  "select",
);
console.log(
  "Verified expression structure, dependency traversal, JSON Schema output, migration replay and query regeneration.",
);
