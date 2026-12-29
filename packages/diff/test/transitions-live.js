import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
import { states, textStates, tour } from "./transition-fixtures.js";

const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");

const catalog = pg
  ? `SELECT
  a.attname,format_type(a.atttypid,a.atttypmod) AS dtype,a.attnotnull,
  pg_get_expr(d.adbin,d.adrelid) AS def,
  (SELECT string_agg(conname||pg_get_constraintdef(oid),',' ORDER BY conname) FROM pg_constraint WHERE conrelid=a.attrelid) AS checks,
  (SELECT string_agg(indexdef,',' ORDER BY indexname) FROM pg_indexes WHERE tablename='state_a' AND schemaname='public') AS indexes,
  (SELECT string_agg(id||':'||coalesce(qty::text,'NULL'),',' ORDER BY id) FROM state_a) AS retained_values
 FROM pg_attribute a LEFT JOIN pg_attrdef d ON a.attrelid=d.adrelid AND a.attnum=d.adnum
 WHERE a.attrelid='state_a'::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`
  : `SELECT column_name,column_type,is_nullable,column_default,
  (SELECT group_concat(concat(constraint_name,check_clause) ORDER BY constraint_name) FROM information_schema.check_constraints WHERE constraint_schema=database() AND constraint_name='ck_qty') AS checks,
  (SELECT group_concat(concat(index_name,seq_in_index,column_name,non_unique) ORDER BY index_name,seq_in_index) FROM information_schema.statistics WHERE table_schema=database() AND table_name='state_a') AS indexes,
  (SELECT group_concat(concat(id,':',coalesce(qty,'NULL')) ORDER BY id) FROM state_a) AS retained_values
 FROM information_schema.columns WHERE table_schema=database() AND table_name='state_a' ORDER BY ordinal_position`;

async function verify(forms, seed) {
  async function inspect(form, sql) {
    if (!form.canOmit) {
      if (sql) await db.execute(sql);
      return db.query(catalog);
    }
    await db.execute(sql + " INSERT INTO state_a(id) VALUES(2);");
    const rows = await db.query(catalog);
    await db.execute("DELETE FROM state_a WHERE id=2;");
    return rows;
  }
  const snapshots = [];
  for (const form of forms) {
    const { ddl } = form;
    await db.execute(
      "DROP TABLE IF EXISTS state_a;" +
        ddl +
        `INSERT INTO state_a(id,qty) VALUES (1,${seed});`,
    );
    const snapshot = await inspect(form, "");
    assert.equal(snapshot.length, 2);
    snapshots.push(snapshot);
  }
  assert.equal(
    new Set(snapshots.map((s) => JSON.stringify(s))).size,
    forms.length,
  );
  const path = tour(forms.length);
  await db.execute(
    "DROP TABLE state_a;" +
      forms[path[0]].ddl +
      `INSERT INTO state_a(id,qty) VALUES (1,${seed});`,
  );
  const seen = new Set();
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1],
      to = path[i];
    const source = forms[from].ddl,
      desired = forms[to].ddl;
    const result = diffSchemas(source, desired, target);
    try {
      assert.equal(result.identical, from === to);
      assert.equal(result.sql.length === 0, from === to);
      assert.equal(result.risk.level === null, from === to);
      assert.deepEqual(await inspect(forms[to], result.sql), snapshots[to]);
      seen.add(from + ":" + to);
    } catch (e) {
      console.error(target, from, to, source, desired, result.sql);
      throw e;
    }
  }
  assert.equal(seen.size, forms.length ** 2);
  return seen.size;
}

try {
  const textCount = await verify(textStates(pg), "'in O''Brien''s shop'");
  const numericCount = await verify(states(pg), "3");
  // Check default semantics with real inserts, including previously stored NULLs.
  const empty =
    "CREATE TABLE ranges(id INT PRIMARY KEY, stamp TIMESTAMP NULL, n INT);";
  const populated =
    "CREATE TABLE ranges(id INT PRIMARY KEY, stamp TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, n INT DEFAULT (2 + 3));";
  await db.execute(empty + " INSERT INTO ranges(id) VALUES(1);");
  for (const [source, desired, key] of [
    [empty, populated, 2],
    [populated, empty, 3],
  ]) {
    const { sql } = diffSchemas(source, desired, target);
    assert.ok(sql);
    await db.execute(sql + " INSERT INTO ranges(id) VALUES(" + key + ");");
  }
  const rows = await db.query(
    "SELECT CASE WHEN stamp IS NULL THEN 'empty' ELSE 'set' END AS status, n FROM ranges ORDER BY id",
  );
  assert.deepEqual(rows, [
    { status: "empty", n: null },
    { status: "set", n: pg ? 5 : "5" },
    { status: "empty", n: null },
  ]);
  console.log(
    dialect,
    version,
    textCount + numericCount,
    "transitions matched fresh catalogs and retained data",
  );
} finally {
  await db.close();
}
