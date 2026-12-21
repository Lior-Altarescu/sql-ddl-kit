// A fresh CREATE is the oracle for both the planner and the rendered ALTERs.
// Each seed changes multiple attributes, including defaults used by future rows.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const config = { dialect, version };
const start = Number(process.env.DIFF_SEED ?? 0);
const count = Number(process.env.DIFF_CASES ?? 60);
assert(Number.isSafeInteger(start) && start >= 0);
assert(Number.isSafeInteger(count) && count > 0 && start + count <= 2 ** 32);

function pair(seed) {
  let state = Math.imul(seed + 1, 0x9e3779b1);
  function pick(...values) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return values[Math.floor((state / 2 ** 32) * values.length)];
  }
  const width = pick(12, 31, 62, 63, 64, 65, 125, 255);
  const scale = pick(2, 3, 4);
  const delta = pick(1, 2, 5, 7);
  const mode = seed % 10;
  const engine = pg ? "" : " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";
  const oldDefault = pick("old", "A", "x''y");
  const nextDefault = pick("new", "a", "O''Neil");
  const direction = pick("ASC", "DESC");
  const collation = pg ? ' COLLATE "C"' : " COLLATE utf8mb4_bin";
  function table(next) {
    const columns = [
      "id INT PRIMARY KEY",
      "label VARCHAR(" +
        (width + (next && mode < 6 ? delta : 0)) +
        ")" +
        (mode === 5 ? collation : "") +
        (next && mode % 2 === 0 ? " NOT NULL" : "") +
        " DEFAULT '" +
        (next && mode !== 9 ? nextDefault : oldDefault) +
        "'",
      "amount DECIMAL(" +
        (10 + (next && mode === 6 ? delta : 0)) +
        "," +
        scale +
        ") NOT NULL DEFAULT " +
        ((seed % 1000) + (next && mode !== 9 ? 1 : 0)),
    ];
    if ((mode === 7 && !next) || (mode === 8 && next))
      columns.push("extra INT DEFAULT 12");
    if (mode === 1 || (mode === 2 && next))
      columns.push(
        "computed DECIMAL(16,4) GENERATED ALWAYS AS (amount * " +
          delta +
          ") STORED",
      );
    if (mode === 3 || (mode === 4 && next))
      columns.push(
        "CONSTRAINT positive CHECK (amount >= " + (next ? "0" : "-1") + ")",
      );
    let ddl =
      "CREATE TABLE inventory(" + columns.join(", ") + ")" + engine + ";";
    if (mode === 5 || mode === 6 || (mode === 9 && next))
      ddl +=
        " CREATE " +
        (next && mode === 6 ? "UNIQUE " : "") +
        "INDEX ix_inventory ON inventory(" +
        (next ? "amount " + direction + ",label" : "label,amount") +
        ");";
    return ddl;
  }
  return { source: table(false), desired: table(true) };
}

const db = connectSession(id, pg, "ddl_test");
async function snapshot() {
  const columns = await db.query(
    pg
      ? `SELECT attname, format_type(atttypid,atttypmod) AS dtype,attnotnull,attgenerated,attcollation,
 pg_get_expr(adbin,adrelid) AS def FROM pg_attribute LEFT JOIN pg_attrdef ON attrelid=adrelid AND attnum=adnum
 WHERE attrelid='inventory'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`
      : "SHOW CREATE TABLE inventory",
  );
  assert.ok(columns.length);
  const indexes = pg
    ? await db.query(
        "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='inventory' ORDER BY indexname",
      )
    : [];
  const constraints = pg
    ? await db.query(
        "SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='inventory'::regclass ORDER BY conname",
      )
    : [];
  const rows = await db.query("SELECT * FROM inventory ORDER BY id");
  assert.equal(rows.length, 3);
  return { columns, indexes, constraints, rows };
}
async function reset(ddl) {
  await db.execute(
    "DROP TABLE IF EXISTS inventory;" +
      ddl +
      " INSERT INTO inventory(id,label,amount) VALUES (1,'café',2.25),(2,'B',0);",
  );
}
async function storage() {
  const [row] = await db.query(
    pg
      ? "SELECT pg_relation_filenode('inventory') AS id"
      : "SELECT TABLE_ID AS id FROM information_schema.INNODB_TABLES WHERE NAME='ddl_test/inventory'",
  );
  assert.ok(row?.id);
  return row.id;
}
let observed = 0;
async function apply(plan) {
  const changes = plan.risk.changes;
  const predictions = changes.map((c) => (pg ? c.table_rewrite : c.algorithm));
  const before = await storage();
  if (pg) await db.execute("BEGIN");
  await db.execute(plan.sql);
  const rebuilt = before !== (await storage());
  // INPLACE can itself rebuild, so storage alone cannot distinguish it from COPY.
  if (
    (pg && predictions.includes(true)) ||
    (!pg && predictions.includes("COPY"))
  ) {
    assert.equal(rebuilt, true);
    observed++;
  } else if (
    predictions.length &&
    predictions.every((p) => p === (pg ? false : "INSTANT"))
  ) {
    assert.equal(rebuilt, false);
    observed++;
  }
  if (pg) {
    const locks = await db.query(
      "SELECT mode FROM pg_locks WHERE pid=pg_backend_pid() AND relation='inventory'::regclass AND granted",
    );
    if (changes.some((c) => c.table_locks === "reads_and_writes_blocked"))
      assert.ok(locks.some((r) => r.mode === "AccessExclusiveLock"));
    await db.execute("COMMIT");
  }
}
let reversed = 0;
try {
  for (let seed = start; seed < start + count; seed++) {
    const { source, desired } = pair(seed);
    let plan;
    try {
      plan = diffSchemas(source, desired, config);
      assert.equal(plan.identical, false);
      assert.ok(plan.sql);
      assert.equal(
        diffSchemas(source + "\n" + plan.sql, desired, config).identical,
        true,
      );
      await reset(desired);
      await db.execute("INSERT INTO inventory(id) VALUES (3)");
      const expected = await snapshot();
      await reset(source);
      await apply(plan);
      await db.execute("INSERT INTO inventory(id) VALUES (3)");
      assert.deepEqual(await snapshot(), expected);
      if (plan.rollbackSQL) {
        await db.execute(plan.rollbackSQL);
        const actual = await snapshot();
        await reset(source);
        await db.execute("INSERT INTO inventory(id) VALUES (3)");
        assert.deepEqual(actual, await snapshot());
        reversed++;
      }
    } catch (error) {
      const failure = {
        config,
        seed,
        source,
        desired,
        plan,
        error: String(error),
      };
      console.error(JSON.stringify(failure));
      const path = join(
        mkdtempSync(join(tmpdir(), "ddl-diff-")),
        "failure.json",
      );
      writeFileSync(path, JSON.stringify(failure, null, 2));
      console.error("Saved", path);
      throw error;
    }
  }
  console.log(
    dialect,
    version,
    count,
    "combined schema pairs matched existing rows, new defaults and catalogs;",
    reversed,
    "rollbacks;",
    observed,
    "storage predictions",
  );
} finally {
  await db.close();
}
