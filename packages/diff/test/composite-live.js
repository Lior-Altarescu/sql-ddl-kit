import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");
const prefix =
  "CREATE TABLE dk_parent(tenant INT, id INT, PRIMARY KEY(tenant,id));CREATE TABLE dk_other(tenant INT,id INT,PRIMARY KEY(tenant,id));";
const forms = [];
for (const parent of ["dk_parent", "dk_other"])
  for (const rule of ["RESTRICT", "CASCADE", "SET NULL"])
    forms.push({
      parent,
      rule,
      sql:
        prefix +
        `CREATE TABLE dk_child(k INT PRIMARY KEY, tenant INT,pid INT,CONSTRAINT dk_link FOREIGN KEY(tenant,pid) REFERENCES ${parent}(tenant,id) ON DELETE ${rule});`,
    });
const catalog = pg
  ? `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='dk_child'::regclass AND contype IN ('p','f') ORDER BY conname`
  : `SELECT r.referenced_table_name, r.delete_rule, k.column_name,k.referenced_column_name,k.ordinal_position FROM information_schema.referential_constraints r JOIN information_schema.key_column_usage k USING (constraint_schema,constraint_name,table_name) WHERE r.constraint_schema=DATABASE() AND r.table_name='dk_child' ORDER BY k.ordinal_position`;
async function inspect() {
  const rows = await db.query(catalog);
  assert.equal(rows.length, 2);
  if (!pg) {
    const indexes = await db.query(
      "SELECT index_name,seq_in_index,column_name FROM information_schema.statistics WHERE table_schema=database() AND table_name='dk_child' ORDER BY index_name,seq_in_index",
    );
    assert.equal(indexes.length, 3);
    rows.push(...indexes);
  }
  return rows;
}
const cleanup =
  "DROP TABLE IF EXISTS dk_child; DROP TABLE IF EXISTS dk_parent; DROP TABLE IF EXISTS dk_other;";
try {
  for (const f of forms) {
    await db.execute(f.sql);
    f.expected = await inspect();
    await db.execute(cleanup);
  }
  assert.equal(
    new Set(forms.map((f) => JSON.stringify(f.expected))).size,
    forms.length,
  );
  let count = 0;
  for (const from of forms) {
    await db.execute(
      from.sql +
        "INSERT INTO dk_parent VALUES(7,2),(8,2); INSERT INTO dk_other VALUES(7,2),(8,2); INSERT INTO dk_child VALUES(1,7,2);",
    );
    for (const to of forms) {
      const plan = diffSchemas(from.sql, to.sql, target);
      assert.equal(plan.identical, from === to);
      if (plan.sql) await db.execute(plan.sql);
      assert.deepEqual(await inspect(), to.expected);
      await assert.rejects(
        db.execute("INSERT INTO dk_child VALUES(2,9,2);"),
        pg ? /foreign key/i : /1452/,
      );
      await db.execute("BEGIN;");
      const remove = `DELETE FROM ${to.parent} WHERE tenant=7 AND id=2;`;
      if (to.rule === "RESTRICT")
        await assert.rejects(db.execute(remove), pg ? /foreign key/i : /1451/);
      else {
        await db.execute(remove);
        const rows = await db.query("SELECT tenant,pid FROM dk_child");
        assert.deepEqual(
          rows,
          to.rule === "CASCADE" ? [] : [{ tenant: null, pid: null }],
        );
      }
      await db.execute("ROLLBACK;");
      const reverse = diffSchemas(to.sql, from.sql, target);
      if (reverse.sql) await db.execute(reverse.sql);
      assert.deepEqual(await inspect(), from.expected);
      assert.equal(
        (await db.query("SELECT k FROM dk_child WHERE tenant=7 AND pid=2"))
          .length,
        1,
      );
      count++;
    }
    await db.execute(cleanup);
  }
  const initial = forms[0].sql;
  const widened = forms[1].sql
    .replace("id INT,", "id BIGINT,")
    .replace("pid INT,", "pid BIGINT,");
  await db.execute(
    initial +
      "INSERT INTO dk_parent VALUES(1,2); INSERT INTO dk_child VALUES(1,1,2);",
  );
  if (!pg)
    await assert.rejects(
      db.execute("ALTER TABLE dk_parent MODIFY COLUMN id BIGINT;"),
      /1833|3780/,
    );
  await db.execute(diffSchemas(initial, widened, target).sql);
  assert.deepEqual(await inspect(), forms[1].expected);
  await db.execute(diffSchemas(widened, initial, target).sql);
  assert.deepEqual(await inspect(), forms[0].expected);
  assert.equal(
    (await db.query("SELECT k FROM dk_child WHERE tenant=1 AND pid=2")).length,
    1,
  );
  await db.execute(cleanup);
  for (const n of [2, 3, 5]) {
    const tables = Array.from({ length: n }, (_, i) => "dk_cycle" + i);
    const sql =
      tables
        .map(
          (t) =>
            `CREATE TABLE ${t}(tenant INT,id INT,pid INT,PRIMARY KEY(tenant,id));`,
        )
        .join("") +
      tables
        .map(
          (t, i) =>
            `ALTER TABLE ${t} ADD CONSTRAINT dk_fk${i} FOREIGN KEY(tenant,pid) REFERENCES ${tables[(i + 1) % n]}(tenant,id);`,
        )
        .join("");
    await db.execute(diffSchemas("", sql, target).sql);
    for (const t of tables)
      await db.execute(`INSERT INTO ${t} VALUES(1,2,NULL);`);
    for (const t of tables) {
      await db.execute(`UPDATE ${t} SET pid=2;`);
      await assert.rejects(
        db.execute(`UPDATE ${t} SET pid=3;`),
        pg ? /foreign key/i : /1452/,
      );
    }
    await db.execute(diffSchemas(sql, "", target).sql);
  }
  console.log(
    dialect,
    version,
    count,
    "composite FK round trips and 3 cyclic graphs verified",
  );
} finally {
  await db.close();
}
