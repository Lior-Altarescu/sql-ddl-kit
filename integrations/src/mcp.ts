#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Runner } from "./runner.js";
const server = new McpServer({ name: "sql-ddl-kit", version: "0.1.0" });
const runner = new Runner();
const sql = z.string().trim().min(1).max(128000);
const schema = sql.describe(
  "Complete DDL text, not a path. Supply all referenced tables.",
);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const table = z.string().min(1).max(256);
const config = {
  dialect: z.enum(["mysql", "postgresql"]).optional().describe("Default mysql"),
  version: z
    .enum(["8.4", "9.7", "26.7", "26.10", "18", "19"])
    .optional()
    .describe("MySQL defaults to 8.4, PostgreSQL to 18"),
};
const pair = { before: schema, after: schema, ...config };
function tool(
  shape: z.ZodRawShape,
  name: string,
  description: string,
  readOnly = true,
) {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.strictObject(shape),
      annotations: { readOnlyHint: readOnly, openWorldHint: false },
    },
    async (args, extra) => {
      try {
        const value = await runner.call(
          name,
          args as Record<string, string>,
          extra.signal,
        );
        return {
          content: [{ type: "text" as const, text: JSON.stringify(value) }],
          structuredContent: value,
        };
      } catch (e) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: e instanceof Error ? e.message : "Failed",
            },
          ],
        };
      }
    },
  );
}
tool(
  { sql, ...config },
  "parse_sql",
  "Parse MySQL or PostgreSQL DDL into a statement tree with source positions.",
);
tool(
  { sql, ...config },
  "validate_schema",
  "Check a complete DDL script. Inspect valid, complete and issues before trusting it.",
);
tool(
  { schema, table, ...config },
  "inspect_table",
  "Inspect columns and constraints in a schema supplied as text.",
);
tool(
  { schema, table, column: table, ...config },
  "find_dependencies",
  "Trace upstream and downstream objects for a column, with direct edges.",
);
tool(
  pair,
  "compare_schemas",
  "Compare two complete DDL snapshots, returning logical changes, risk and SQL.",
);
tool(
  { schema: z.string().max(128000), sql, ...config },
  "analyze_migration",
  "Replay migration SQL over a baseline. Report step risks, including destructive intermediate changes.",
);
tool(
  pair,
  "generate_migration",
  "Generate reviewable SQL from complete before and after definitions. Never applies the SQL.",
);
tool(
  { schema, ...config },
  "generate_json_schema",
  "Generate JSON Schema documents for stored rows.",
);
tool(
  {
    databaseId: id,
    version: z.enum(["8.4", "9.7", "26.7", "26.10"]).optional(),
    sql: sql.optional(),
  },
  "create_database",
  "Create a disposable MyLiteDB database, optionally seeded with SQL. MySQL subset only.",
  false,
);
tool(
  { databaseId: id, sql },
  "execute_sql",
  "Execute SQL in a local database. Up to 100 rows and last 20 statements. Earlier statements may persist after an error.",
  false,
);
tool(
  { databaseId: id, newId: id },
  "fork_database",
  "Create an independent copy of a local database.",
  false,
);
tool(
  { databaseId: id },
  "reset_database",
  "Erase the local database contents, including any initial fixture.",
  false,
);
tool(
  { databaseId: id },
  "close_database",
  "Discard a local database and release its slot.",
  false,
);
const transport = new StdioServerTransport(process.stdin, process.stdout, {
  maxBufferSize: 2000000,
});
server.server.onclose = () => runner.dispose();
process.stdin.once("end", () => runner.dispose());
process.once("exit", () => runner.dispose());
await server.connect(transport);
