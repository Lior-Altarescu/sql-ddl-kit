# SQL DDL Kit MCP server

Review MySQL or PostgreSQL DDL and run disposable MySQL-compatible fixtures in MyLiteDB. This directory is a private local project independent of the published library workspaces. Node.js 24+ is required.

```sh
cd integrations
npm ci --ignore-scripts
npm test
npm start
```

The last command waits for an MCP client on standard input. After building, point a stdio client at the absolute path to the generated entry point.

```json
{"mcpServers":{"sql-ddl-kit":{"command":"node","args":["/absolute/path/to/sql-ddl-kit/integrations/dist/mcp.js"]}}}
```

## Example session

Call the tools in order with these arguments. Each line shows a tool name and its JSON input. The client handles the MCP transport.

```text
create_database {"databaseId":"seed","sql":"CREATE TABLE books (id INT PRIMARY KEY, stock INT); INSERT INTO books VALUES (1,100);"}
fork_database {"databaseId":"seed","newId":"sale"}
execute_sql {"databaseId":"sale","sql":"UPDATE books SET stock=90; SELECT stock FROM books;"}
execute_sql {"databaseId":"seed","sql":"SELECT stock FROM books;"}
close_database {"databaseId":"sale"}
close_database {"databaseId":"seed"}
```

The sale returns 90 and the original returns 100. Use reset_database with databaseId to empty a database. A reset discards its seed too. A failed batch can leave earlier statements applied. Fork first when testing uncertain changes.

## Schema review

Static tools take SQL text, independently of the disposable databases. Use dialect mysql (default 8.4, also 9.7, 26.7 and 26.10) or postgresql (default 18, also 19). Client calls return structured content and matching JSON text.

| Tool | Required input |
| --- | --- |
| parse_sql, validate_schema | sql |
| inspect_table | schema, table |
| find_dependencies | schema, table, column |
| compare_schemas, generate_migration | before, after (complete definitions) |
| analyze_migration | schema (baseline), sql (ordered pending DDL) |
| generate_json_schema | schema |

```json
{"schema":"CREATE TABLE books (id INT PRIMARY KEY, stock INT);","sql":"ALTER TABLE books DROP COLUMN stock;"}
```

This migration is critical. Check both steps and risk. The generated SQL describes the final schema difference and can omit intermediate operations. Do not treat it as a replay script. A static model cannot guarantee lock duration or application compatibility. Verify with the real database before deployment.

## Boundaries

One stdio process owns one session. There is no HTTP listener, file path input, database URL or credential input. The client supplies text. Use trusted fixtures and treat all SQL and returned values as data. Execution uses only the embedded MySQL subset. Up to eight databases, one call at a time, 128,000 characters per SQL field, 100 migration steps, last 20 execution results and 100 rows total. The engine process has a 128 MiB V8 old-space limit and a 128 MiB Wasm memory limit, not a total OS memory quota. A timeout (10 seconds), cancellation or engine crash clears all databases. Results over 512 KB fail. Use an OS sandbox for hostile workloads.

