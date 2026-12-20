import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const target = { dialect, version };
const db = connectSession(id, pg, "ddl_test");
let count = 0;
const table = (type, options = "") =>
  `CREATE TABLE conversion_probe (id INT PRIMARY KEY, v ${type}) ${options};`;
const values = pg
  ? "SELECT id,v::text AS val FROM conversion_probe ORDER BY id"
  : "SELECT id,CAST(v AS CHAR CHARACTER SET utf8mb4) AS val FROM conversion_probe ORDER BY id";
const metadata = pg
  ? `SELECT format_type(a.atttypid,a.atttypmod) AS dtype,a.attcollation, pg_get_expr(d.adbin,d.adrelid) AS def
FROM pg_attribute a LEFT JOIN pg_attrdef d ON a.attrelid=d.adrelid AND a.attnum=d.adnum
WHERE a.attrelid='conversion_probe'::regclass AND a.attname='v'`
  : `SELECT column_type, character_set_name,collation_name,column_default, is_nullable
FROM information_schema.columns WHERE table_schema=database() AND table_name='conversion_probe' AND column_name='v'`;
async function snapshot() {
  const cols = await db.query(metadata);
  const rows = await db.query(values);
  assert.equal(cols.length, 1);
  assert.equal(rows.length, 3);
  return { cols, rows };
}
async function verify(source, desired, value, config = target) {
  const plan = diffSchemas(source, desired, config);
  assert.ok(plan.sql);
  const seed = `INSERT INTO conversion_probe VALUES(1,'${value}'),(2,NULL);`;
  const insert = "INSERT INTO conversion_probe(id) VALUES(3);";
  try {
    await db.execute(
      "DROP TABLE IF EXISTS conversion_probe;" + desired + seed + insert,
    );
    const expected = await snapshot();
    await db.execute(
      "DROP TABLE conversion_probe;" + source + seed + plan.sql + insert,
    );
    assert.deepEqual(await snapshot(), expected);
    ++count;
  } catch (e) {
    console.error(target, source, desired, plan.sql);
    throw e;
  }
  return plan;
}
try {
  if (pg) {
    await db.execute(
      "SET client_min_messages=warning; SET TIME ZONE 'UTC'; SET DateStyle='ISO, YMD';",
    );
    const inputs = [
      ["smallint", "-17"],
      ["integer", "123"],
      ["bigint", "9223372036854775807"],
      ["decimal(8,2)", "12.349"],
      ["numeric", "1.3"],
      ["float8", "0.25"],
      ["real", "0.25"],
      ["float", "0.25"],
      ["bool", "true"],
      ["uuid", "105ec762-7042-4ca8-9a97-24de7f2e0974"],
      ["json", '{"x":1}'],
      ["jsonb", '{"x":1,"x":2}'],
      ["date", "2026-05-27"],
      ["time(2)", "19:20:21.563"],
      ["timetz", "19:20:21+05"],
      ["timestamp", "2026-05-27 19:20:21"],
      ["timestamp with time zone", "2026-05-27 19:20:21+05"],
      ["interval", "3 days"],
      ["inet", "192.0.2.1"],
      ["cidr", "192.0.2.0/24"],
      ["macaddr", "08:00:2b:01:02:03"],
      ["macaddr8", "08:00:2b:01:02:03:04:05"],
      ["xml", "<a/>"],
    ];
    for (const from of ["TEXT", "VARCHAR(100)", "CHAR(100)"]) {
      for (const [to, value] of inputs) {
        const desired = table(to + " DEFAULT '" + value + "'");
        const plan = await verify(
          table(from + " DEFAULT 'old'"),
          desired,
          value,
        );
        assert.match(plan.sql, /USING CAST/);
        assert.equal(plan.rollbackSQL, null);
      }
    }
    for (const collate of ['"C"', '"POSIX"']) {
      await verify(
        table("text DEFAULT 'old'"),
        table("varchar(80) COLLATE " + collate + " DEFAULT 'new'"),
        "café",
      );
    }
    for (const to of [
      "integer",
      "numeric",
      "uuid",
      "jsonb",
      "boolean",
      "date",
      "inet",
      "varchar(2)",
    ]) {
      const source = table("TEXT DEFAULT 'before'");
      const { sql } = diffSchemas(source, table(to), target);
      await db.execute(
        "DROP TABLE conversion_probe;" +
          source +
          "INSERT INTO conversion_probe VALUES(1,'invalid'); BEGIN;",
      );
      await assert.rejects(db.execute(sql), /invalid|too long/i);
      await db.execute("ROLLBACK; INSERT INTO conversion_probe(id) VALUES(2);");
      assert.deepEqual(
        (await db.query(values)).map((r) => r.val),
        ["invalid", "before"],
      );
    }
  } else {
    for (const sqlMode of [
      "STRICT_TRANS_TABLES",
      "STRICT_ALL_TABLES",
      "TRADITIONAL",
    ]) {
      await db.execute("SET SESSION sql_mode='" + sqlMode + "'");
      const config = { ...target, sqlMode };
      for (const [type, input] of [
        ["INT", "1"],
        ["BIGINT UNSIGNED", "4294967296"],
        ["DECIMAL(9,2)", "123.45"],
        ["DOUBLE", "0.125"],
        ["DATE", "2026-05-27"],
        ["DATETIME(3)", "2026-05-27 19:20:21.234"],
        ["TIME", "12:34:56"],
        ["JSON", '{"a":1}'],
      ]) {
        await verify(
          table("VARCHAR(100) DEFAULT 'old'"),
          table(type + (type === "JSON" ? "" : " DEFAULT '" + input + "'")),
          input,
          config,
        );
      }
      for (const to of ["INT", "DATE", "VARCHAR(2)"]) {
        const source = table("VARCHAR(80) DEFAULT 'old'");
        const { sql } = diffSchemas(source, table(to), config);
        await db.execute(
          "DROP TABLE conversion_probe;" +
            source +
            "INSERT INTO conversion_probe VALUES(1,'invalid');",
        );
        const previous = await db.query(metadata);
        await assert.rejects(db.execute(sql), /incorrect|too long|truncated/i);
        assert.deepEqual(await db.query(metadata), previous);
        await db.execute("INSERT INTO conversion_probe(id) VALUES(2);");
        assert.deepEqual(
          (await db.query(values)).map((r) => r.val),
          ["invalid", "old"],
        );
      }
      for (const old of ["ascii", "latin1", "utf8mb3", "utf8mb4"])
        for (const collation of ["utf8mb4_0900_ai_ci", "utf8mb4_0900_as_cs"]) {
          const ddl = "VARCHAR(80) DEFAULT 'new'";
          const source = table(
            ddl,
            "CHARSET=" + old + " COLLATE=" + old + "_bin",
          );
          const desired = table(ddl, "CHARSET=utf8mb4 COLLATE=" + collation);
          await verify(
            source,
            desired,
            old === "ascii" ? "cafe" : old === "utf8mb4" ? "café 🍕" : "café",
            config,
          );
          assert.throws(
            () => diffSchemas(source, desired, { ...target, sqlMode: "" }),
            /strict MySQL/,
          );
        }
    }
  }
  console.log(
    dialect,
    version,
    count,
    "conversions matched fresh catalogs, values and defaults",
  );
} finally {
  await db.close();
}
