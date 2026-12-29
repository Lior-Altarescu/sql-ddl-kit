// Execute 100 cases per release, drawn from evenly spaced slices of the
// deterministic offline campaign. Actual catalogs serve as a second oracle.
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
import { expressionTargets } from "../../core/test/expression-targets.js";
import { pair, total } from "./fuzz-pairs.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const index = expressionTargets.findIndex(
  (c) => c.dialect === dialect && c.version === version,
);
assert.notEqual(index, -1);
const config = expressionTargets[index];
const db = connectSession(id, pg, "ddl_test");
const catalog = pg
  ? `SELECT attname,format_type(atttypid,atttypmod) AS dtype,attnotnull,
 pg_get_expr(adbin,adrelid) AS def,
 (SELECT string_agg(indexdef,',' ORDER BY indexname) FROM pg_indexes WHERE schemaname='public' AND tablename='specimens') AS indexes,
 (SELECT string_agg(pg_get_constraintdef(oid),',' ORDER BY conname) FROM pg_constraint WHERE conrelid=attrelid) AS constraints
 FROM pg_attribute LEFT JOIN pg_attrdef ON attrelid=adrelid AND attnum=adnum WHERE attrelid='specimens'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`
  : `SELECT column_name,column_type,is_nullable,column_default,
 (SELECT group_concat(concat(index_name,seq_in_index,column_name,non_unique) ORDER BY index_name,seq_in_index) FROM information_schema.statistics WHERE table_schema=database() AND table_name='specimens') AS indexes,
 (SELECT group_concat(check_clause) FROM information_schema.check_constraints WHERE constraint_schema=database() AND constraint_name='ck_qty') AS checks
 FROM information_schema.columns WHERE table_schema=database() AND table_name='specimens' ORDER BY ordinal_position`;
async function snapshot() {
  const columns = await db.query(catalog);
  const rows = await db.query("SELECT * FROM specimens ORDER BY id");
  assert.ok(columns.length >= 3);
  assert.equal(rows.length, 1);
  return { columns, rows };
}
async function reset(ddl, name) {
  await db.execute(
    "DROP TABLE IF EXISTS specimens;" +
      ddl +
      "INSERT INTO specimens(id," +
      name +
      ",qty) VALUES(1,'sale',7);",
  );
}
// Cover every mutation mode once per slice. Fixed-stride sampling can
// correlate with the generator and omit classes of edits on a version.
function* ordinals() {
  const size = expressionTargets.length;
  for (let start = 0; start < total; start += total / 10) {
    const seen = new Set();
    for (
      let i = Math.ceil(start / size) * size + index;
      i < start + total / 10;
      i += size
    ) {
      const mode = pair(i, dialect).mode;
      if (seen.has(mode)) continue;
      seen.add(mode);
      yield i;
      if (seen.size === 10) break;
    }
    assert.equal(seen.size, 10);
  }
}
let reversals = 0;
try {
  for (const i of ordinals()) {
    const { source, desired, name } = pair(i, dialect);
    const { sql, rollbackSQL } = diffSchemas(source, desired, config);
    try {
      await reset(desired, name);
      const expected = await snapshot();
      await reset(source, name);
      const original = rollbackSQL ? await snapshot() : null;
      if (sql) await db.execute(sql);
      assert.deepEqual(await snapshot(), expected);
      if (rollbackSQL) {
        await db.execute(rollbackSQL);
        assert.deepEqual(await snapshot(), original);
        reversals++;
      }
    } catch (err) {
      console.error({ config, i, source, desired, sql, rollbackSQL });
      throw err;
    }
  }
  assert.equal(reversals, 10);
  console.log(
    dialect,
    version,
    "100 seeded fuzz cases matched fresh catalogs and rows,",
    reversals,
    "rollbacks verified",
  );
} finally {
  await db.close();
}
