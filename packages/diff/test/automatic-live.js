import assert from "node:assert/strict";
import { SchemaDiff } from "../dist/index.js";
import { connectSession } from "./session.js";
import { tour } from "./transition-fixtures.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const comparator = new SchemaDiff({ dialect, version });
const db = connectSession(id, pg, "ddl_test");
const forms = Array.from({ length: 64 }, (_, i) => {
  const name = i & 1 ? "email_address" : "email";
  const email =
    name +
    " VARCHAR(" +
    (i & 2 ? 120 : 80) +
    ")" +
    (i & 4 ? " NOT NULL" : "") +
    (i & 8 ? " DEFAULT 'pending'" : i & 4 && pg ? " DEFAULT 'initial'" : "");
  const age = "age " + (i & 16 ? "BIGINT" : "INT");
  const columns = pg || i & 16 ? [age, email] : [email, age];
  const ddl =
    "CREATE TABLE customers(id INT PRIMARY KEY," +
    columns.join(",") +
    ")" +
    (pg ? "" : " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4") +
    ";" +
    (i & 32 ? "CREATE INDEX by_email ON customers(" + name + ");" : "");
  return {
    name,
    ddl,
    value: i & 8 ? "pending" : i & 4 ? (pg ? "initial" : "") : null,
  };
});
const catalog = pg
  ? `SELECT attname,format_type(atttypid,atttypmod) AS dtype,attnotnull,
pg_get_expr(adbin,adrelid) AS def,
(SELECT string_agg(indexdef,',' ORDER BY indexname) FROM pg_indexes WHERE schemaname='public' AND tablename='customers') AS indexes,
(SELECT jsonb_agg(c ORDER BY id) FROM customers c) AS records
FROM pg_attribute LEFT JOIN pg_attrdef ON attrelid=adrelid AND attnum=adnum WHERE attrelid='customers'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`
  : `SELECT column_name,column_type,is_nullable,column_default,
 (SELECT group_concat(concat(index_name,seq_in_index,column_name,non_unique) ORDER BY index_name,seq_in_index) FROM information_schema.statistics WHERE table_schema=database() AND table_name='customers') AS indexes,
 (SELECT group_concat(concat(id,':',age,':',CONTACT) ORDER BY id) FROM customers) AS records
 FROM information_schema.columns WHERE table_schema=database() AND table_name='customers' ORDER BY ordinal_position`;
const snapshot = ({ name }) => db.query(catalog.replace("CONTACT", name));
async function reset({ ddl, name }) {
  await db.execute(
    "DROP TABLE IF EXISTS customers;" +
      ddl +
      " INSERT INTO customers(id,age," +
      name +
      ") VALUES(1,41,'alpha'),(2,54,'beta');",
  );
}
try {
  const refs = [];
  for (const f of forms) {
    await reset(f);
    refs.push(await snapshot(f));
  }
  assert.equal(new Set(refs.map((s) => JSON.stringify(s))).size, forms.length);
  const path = tour(forms.length);
  await reset(forms[path[0]]);
  let replacements = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i],
      src = forms[a],
      dest = forms[b];
    let plan;
    try {
      // PostgreSQL keeps dropped attributes in pg_attribute. Keep the
      // same transition coverage in bounded histories so the fixture
      // itself never runs out of physical column slots.
      if (pg && i % 128 === 0) {
        await reset(src);
        assert.deepEqual(await snapshot(src), refs[a]);
      }
      plan = comparator.compare(src.ddl, dest.ddl);
      assert.equal(plan.identical, a === b);
      assert.equal(!!plan.sql, a !== b);
      assert.doesNotMatch(plan.sql, /RENAME COLUMN|CHANGE COLUMN/i);
      if (src.name !== dest.name) {
        assert.match(plan.sql, /DROP COLUMN/);
        assert.match(plan.sql, /ADD COLUMN/);
        assert.equal(plan.risk.level, "critical");
        assert.equal(plan.rollbackSQL, null);
        replacements++;
      } else assert.doesNotMatch(plan.sql, /DROP COLUMN|ADD COLUMN/);
      if (plan.sql) await db.execute(plan.sql);
      if (src.name !== dest.name) {
        assert.deepEqual(
          await db.query(
            "SELECT " + dest.name + " AS v FROM customers ORDER BY id",
          ),
          [{ v: dest.value }, { v: dest.value }],
        );
        await db.execute(
          "UPDATE customers SET " +
            dest.name +
            "=CASE id WHEN 1 THEN 'alpha' ELSE 'beta' END;",
        );
      }
      assert.deepEqual(await snapshot(dest), refs[b]);
    } catch (error) {
      console.error({ dialect, version, a, b, src, dest, plan });
      throw error;
    }
  }
  assert.equal(replacements, 2048);
  console.log(
    dialect,
    version,
    path.length - 1,
    "automatic comparisons,",
    replacements,
    "replacements verified new defaults, retained unrelated values and fresh catalogs",
  );
} finally {
  await db.close();
}
