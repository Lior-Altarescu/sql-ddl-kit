#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { discoverPostgresCatalog, postgresCatalogSQL } from "../dist/index.js";

const args = process.argv.slice(2);
const usage = `Usage: ddl-pg-catalog [--sql | --help]

Export a PostgreSQL catalog as JSON using psql and its PG* connection settings.
Use --sql to print the read-only query without connecting to a database.`;

if (args.length === 1 && args[0] === "--sql") {
  console.log(postgresCatalogSQL + ";");
} else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  console.log(usage);
} else if (args.length) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const manifest = await discoverPostgresCatalog({
      async query(sql) {
        const manifest = execFileSync(
          "psql",
          ["-XqAt", "-v", "ON_ERROR_STOP=1"],
          {
            input: sql + ";",
            encoding: "utf8",
            env: { ...process.env, PGCLIENTENCODING: "UTF8" },
            maxBuffer: 128 * 1024 * 1024,
            stdio: ["pipe", "pipe", "inherit"],
          },
        );
        return { rows: [{ manifest }] };
      },
    });
    console.log(JSON.stringify(manifest, null, 2));
  } catch (error) {
    const detail =
      error.code === "ENOENT"
        ? "psql was not found on PATH. Install the PostgreSQL client or use --sql."
        : error.message;
    console.error("ddl-pg-catalog: " + detail);
    process.exitCode = 1;
  }
}
