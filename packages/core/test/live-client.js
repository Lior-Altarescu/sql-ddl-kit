// This adapter runs trusted test fixtures only. No network ports are opened.
// Each sql() call corresponds to one invocation of psql -XqAt / mysql -NBr.
import { execFile } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { createConnection } from "mysql2/promise";

const exec = promisify(execFile);
function defaultDb(pg) {
  const name = process.env.KIT_DATABASE || (pg ? "postgres" : "ddl_test");
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))
    throw Error("Invalid KIT_DATABASE");
  return name;
}

export async function cli(id, image, input) {
  const pg = image.startsWith("postgres:");
  const args = pg
    ? [
        "psql",
        "-XqAt",
        "-U",
        "postgres",
        "-d",
        defaultDb(pg),
        "-v",
        "ON_ERROR_STOP=1",
      ]
    : ["mysql", "-uroot", "-NBr", defaultDb(pg)];
  const result = exec("docker", ["exec", "-i", id, ...args], {
    encoding: "utf8",
    maxBuffer: 10e6,
  });
  // If docker fails before reading stdin, report its exit error instead of EPIPE.
  result.child.stdin.on("error", (err) => {
    if (err.code !== "EPIPE") throw err;
  });
  result.child.stdin.end(input);
  try {
    return (await result).stdout.trim();
  } catch (err) {
    if (
      pg
        ? err.code === 3 && /^ERROR:/m.test(err.stderr)
        : err.code === 1 && /^ERROR \d+ .* at line /m.test(err.stderr)
    )
      err.isSqlError = true;
    throw err;
  }
}

// Keep all values as text, including 64-bit numbers, arrays and duplicate labels.
// PostgreSQL simple-query batches execute in one implicit transaction unless
// the fixture supplies explicit transaction control. Do not use for psql commands.
async function postgres(host, database) {
  const db = new Client({
    host,
    port: 5432,
    database,
    user: "postgres",
    ssl: false,
    sslnegotiation: "postgres",
    password: () => {
      throw Error("Unexpected password request on test socket");
    },
    options: "-c client_encoding=UTF8",
    client_encoding: "UTF8",
    application_name: "kit-live-test",
    replication: "false",
    connectionTimeoutMillis: 10000,
  });
  await db.connect();
  return {
    db,
    async run(text) {
      const results = await db.query({
        text,
        rowMode: "array",
        types: { getTypeParser: () => (s) => s },
      });
      return [results]
        .flat()
        .flatMap((set) => set.rows.map((row) => row.join("|")))
        .join("\n")
        .trim();
    },
    async reset() {
      if (db.getTransactionStatus() !== "I") await db.query("ROLLBACK");
      await db.query("DISCARD ALL");
    },
  };
}

async function mysql(host, database) {
  const db = await createConnection({
    socketPath: join(host, "mysql.sock"),
    database,
    user: "root",
    multipleStatements: true,
    charset: "UTF8MB4",
    rowsAsArray: true,
    typeCast: false,
    flags: "-LOCAL_FILES",
  });
  return {
    db,
    async run(text) {
      const [rows, fields] = await db.query(text);
      // A multi-statement response includes result headers for statements
      // without rows. Only arrays of rows contribute to stdout.
      const sets =
        Array.isArray(fields?.[0]) || fields?.[0] === undefined ? rows : [rows];
      return (Array.isArray(sets) ? sets : [])
        .filter(Array.isArray)
        .flatMap((set) =>
          set.map((row) => row.map((v) => v ?? "NULL").join("\t")),
        )
        .join("\n")
        .trim();
    },
    async reset() {
      await db.reset();
      // COM_RESET_CONNECTION does not reset the selected database.
      await db.query("USE " + db.escapeId(database));
    },
  };
}

export async function connect(id, image) {
  const host = process.env.KIT_SOCKET_DIR;
  if (!host)
    return { sql: (input) => cli(id, image, input), close: async () => {} };
  if (!isAbsolute(host)) throw Error("KIT_SOCKET_DIR must be an absolute path");
  const pg = image.startsWith("postgres:");
  const { db, run, reset } = await (pg ? postgres : mysql)(host, defaultDb(pg));
  let fatal;
  db.on("error", (err) => {
    fatal = err;
  });
  async function execute(input) {
    if (fatal) throw fatal;
    try {
      return await run(input);
    } catch (err) {
      const state = pg ? err.code : err.sqlState;
      if (
        !state ||
        /^(08|53|57|58|XX)/.test(state) ||
        (pg ? err.severity !== "ERROR" : err.fatal || !err.errno)
      )
        throw err;
      const stderr = pg
        ? "ERROR: " + err.message
        : "ERROR " + err.errno + " (" + state + "): " + err.sqlMessage;
      throw Object.assign(new Error(stderr, { cause: err }), {
        stderr,
        isSqlError: true,
      });
    } finally {
      // A failed reset invalidates the session, even after an expected rejection.
      try {
        await reset();
      } catch (err) {
        fatal = err;
        throw err;
      }
    }
  }
  // Serialize the query AND its reset, including concurrent test calls.
  let tail = Promise.resolve();
  return {
    sql(input) {
      const result = tail.then(() => execute(input));
      tail = result.catch(() => {});
      return result;
    },
    async close() {
      await tail;
      await db.end();
      if (fatal) throw fatal;
    },
  };
}
