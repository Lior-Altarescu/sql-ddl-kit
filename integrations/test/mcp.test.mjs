import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Runner } from "../dist/runner.js";
import { validate, target, analyze } from "../dist/schema.js";
const schema = "CREATE TABLE books(id INT PRIMARY KEY, stock INT);";
async function connect(t) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/mcp.js"],
    }),
  );
  t.after(() => client.close());
  return {
    client,
    call: async (name, args, error = false) => {
      const r = await client.callTool({ name, arguments: args });
      assert.equal(!!r.isError, error, r.content[0].text.slice(0, 300));
      if (error) return r.content[0].text;
      assert.deepEqual(r.structuredContent, JSON.parse(r.content[0].text));
      return r.structuredContent;
    },
  };
}
test("stdio negotiation and static tools", async (t) => {
  const { client, call } = await connect(t);
  assert.equal((await client.listTools()).tools.length, 13);
  assert.equal(
    (await call("parse_sql", { sql: schema })).statements[0].kind,
    "CreateTable",
  );
  assert.equal(
    (
      await call("validate_schema", {
        sql: schema,
        dialect: "postgresql",
        version: "18",
      })
    ).valid,
    true,
  );
  assert.equal(
    (await call("validate_schema", { sql: "CREATE TABLE (" })).valid,
    false,
  );
  assert.equal(
    (await call("inspect_table", { schema, table: "books" })).columns[1].name,
    "stock",
  );
  assert.ok(
    (await call("find_dependencies", { schema, table: "books", column: "id" }))
      .downstream.length,
  );
  assert.equal(
    (await call("compare_schemas", { before: schema, after: schema }))
      .identical,
    true,
  );
  const after = "CREATE TABLE books(id INT PRIMARY KEY);";
  assert.match(
    (await call("generate_migration", { before: schema, after })).sql,
    /DROP COLUMN/,
  );
  assert.equal(
    (
      await call("analyze_migration", {
        schema,
        sql: "ALTER TABLE books DROP stock; ALTER TABLE books ADD stock INT;",
      })
    ).risk.level,
    "critical",
  );
  assert.ok(
    (await call("generate_json_schema", { schema })).schemas.books.properties
      .stock,
  );
  await call(
    "parse_sql",
    { sql: schema, dialect: "mysql", version: "18" },
    true,
  );
  await call("inspect_table", { schema, table: "missing" }, true);
  await call("parse_sql", { sql: schema, path: "other" }, true);
});
test("local forks and sessions are independent, errors release slots", async (t) => {
  const { call } = await connect(t);
  const other = await connect(t);
  const databaseId = "catalog",
    sql = "SELECT stock FROM books",
    query = (id) => call("execute_sql", { databaseId: id, sql });
  await call("create_database", { databaseId, sql: "wrong query" }, true);
  await call("create_database", {
    databaseId,
    sql: schema + " INSERT INTO books VALUES(1,100);",
  });
  await call("create_database", { databaseId }, true);
  await other.call("execute_sql", { databaseId, sql }, true);
  await call("fork_database", { databaseId, newId: "copy" });
  await call("execute_sql", {
    databaseId: "copy",
    sql: "UPDATE books SET stock=90;",
  });
  assert.equal((await query("copy")).results[0].rows[0].stock, 90);
  assert.equal((await query(databaseId)).results[0].rows[0].stock, 100);
  await call("reset_database", { databaseId });
  await call("execute_sql", { databaseId, sql }, true);
  await call("close_database", { databaseId });
  await call("close_database", { databaseId }, true);
  const many = await call("execute_sql", {
    databaseId: "copy",
    sql: "SELECT 1;".repeat(22),
  });
  assert.equal(many.results.length, 20);
  assert.equal(many.truncated, true);
  for (let i = 0; i < 7; i++)
    await call("fork_database", { databaseId: "copy", newId: "db" + i });
  await call("create_database", { databaseId }, true);
});
test("source locations, truncate and worker deadlines", async () => {
  assert.equal(
    validate(schema + "\nALTER TABLE books DROP missing;", target()).issues[0]
      .line,
    2,
  );
  assert.equal(
    analyze(schema, "TRUNCATE TABLE books;", target()).risk.level,
    "critical",
  );
  const slow = new Runner(1);
  try {
    await assert.rejects(slow.call("catalog", { schema }), /timed out/);
  } finally {
    slow.dispose();
  }
});
