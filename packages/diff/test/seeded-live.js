import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
import { pairs } from "./seeded-pairs.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");
const config = { dialect, version };
const catalog = pg
  ? `SELECT attname,format_type(atttypid,atttypmod) AS dtype,attnotnull,
 pg_get_expr(adbin,adrelid) AS def,
 (SELECT string_agg(indexdef,',' ORDER BY indexname) FROM pg_indexes WHERE schemaname='public' AND tablename='r') AS indexes
 FROM pg_attribute LEFT JOIN pg_attrdef ON attrelid=adrelid AND attnum=adnum WHERE attrelid='r'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`
  : `SELECT column_name,column_type,is_nullable,column_default,
 (SELECT group_concat(concat(index_name,seq_in_index,column_name,non_unique) ORDER BY index_name,seq_in_index) FROM information_schema.statistics WHERE table_schema=database() AND table_name='r') AS indexes
 FROM information_schema.columns WHERE table_schema=database() AND table_name='r' ORDER BY ordinal_position`;
async function inspect(ddl, name, patch = "") {
  await db.execute(
    "DROP TABLE IF EXISTS r;" +
      ddl +
      "INSERT INTO r(id," +
      name +
      ",amount) VALUES(1,'first',3),(2,'second',9);" +
      patch,
  );
  const columns = await db.query(catalog);
  const rows = await db.query("SELECT * FROM r ORDER BY id");
  assert.ok(columns.length >= 3);
  assert.equal(rows.length, 2);
  return { columns, rows };
}
let count = 0;
try {
  for (const { source, destination, name } of pairs(dialect)) {
    const plan = diffSchemas(source, destination, config);
    assert.ok(plan.sql);
    try {
      const expected = await inspect(destination, name);
      const actual = await inspect(source, name, plan.sql);
      assert.deepEqual(actual, expected);
    } catch (e) {
      console.error(dialect, version, count, source, destination, plan.sql);
      throw e;
    }
    count++;
  }
  assert.equal(count, 1000);
  console.log(
    dialect,
    version,
    count,
    "seeded migrations matched fresh catalogs and retained both rows",
  );
} finally {
  await db.close();
}
