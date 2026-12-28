import assert from "node:assert/strict";
import { diffSchemas, readMysqlContext } from "../dist/index.js";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const db = connectSession(id, false, "ddl_test");
const { target, options: defaults } = await readMysqlContext(db.query, {
  dialect,
  version,
});
const options = {
  structuredStatements: true,
  combineCompatibleAlters: true,
  ...defaults,
};
const show = async (name) =>
  (await db.query("SHOW CREATE TABLE " + name))[0]["Create Table"] + ";";
const current = async () =>
  (await show("sem_parent")) + (await show("sem_child"));
const diff = async (ddl) => diffSchemas(await current(), ddl, target, options);
const parent = "CREATE TABLE sem_parent(a INT,b INT,PRIMARY KEY(a,b));";
const child =
  "CREATE TABLE sem_child(id BIGINT AUTO_INCREMENT PRIMARY KEY,x INT,y INT,updated TIMESTAMP DEFAULT NOW() ON UPDATE CURRENT_TIMESTAMP(),user INT(11), n INT AS (user + 1) STORED, FOREIGN KEY(x,y) REFERENCES sem_parent(a,b) ON UPDATE NO ACTION);";
try {
  await db.execute("SET sql_generate_invisible_primary_key=ON");
  await db.execute("CREATE TABLE sem_inv(v INT)");
  const invisible = await show("sem_inv");
  assert.throws(
    () =>
      diffSchemas(invisible, "CREATE TABLE sem_inv(v INT);", target, options),
    /invisible primary key/,
  );
  await db.execute("SET sql_generate_invisible_primary_key=OFF");
  await db.execute(parent);
  await db.execute(child);
  await db.execute("INSERT INTO sem_parent VALUES (1,2)");
  await db.execute("INSERT INTO sem_child(x,y,user) VALUES (1,2,9)");
  assert.equal((await diff(parent + child)).sql, "");
  await assert.rejects(
    db.execute("INSERT INTO sem_child(x,y) VALUES(1,3)"),
    /1452/,
  );
  const changed =
    parent +
    child
      .replace("+ 1", "+ 2")
      .replace("ON UPDATE NO ACTION", "ON UPDATE NO ACTION ON DELETE CASCADE");
  const migration = await diff(changed);
  const nextId = (await show("sem_child")).match(/AUTO_INCREMENT=(\d+)/)[1];
  assert.match(migration.sql, /DROP FOREIGN KEY [^;]+, ADD FOREIGN KEY/);
  assert.match(migration.sql, /ON DELETE CASCADE/);
  for (const step of migration.statements) await db.execute(step.sql);
  assert.equal(
    (await show("sem_child")).match(/AUTO_INCREMENT=(\d+)/)[1],
    nextId,
  );
  assert.equal((await diff(changed)).sql, "");
  assert.deepEqual(await db.query("SELECT id,n FROM sem_child"), [
    { id: "1", n: "11" },
  ]);
  await db.execute("INSERT INTO sem_child(x,y,user) VALUES(1,2,8)");
  assert.equal(
    (await db.query("SELECT MAX(id) AS last_id FROM sem_child"))[0].last_id,
    nextId,
  );
  const seeded = changed.replace(
    "ON DELETE CASCADE);",
    "ON DELETE CASCADE) AUTO_INCREMENT=1000;",
  );
  const seedPlan = await diff(seeded);
  assert.match(seedPlan.sql, /AUTO_INCREMENT=1000/);
  for (const step of seedPlan.statements) await db.execute(step.sql);
  await db.execute("INSERT INTO sem_child(x,y,user) VALUES(1,2,5)");
  assert.equal(
    (await db.query("SELECT MAX(id) AS last_id FROM sem_child"))[0].last_id,
    "1000",
  );
  assert.equal(
    diffSchemas(await current(), seeded, target, {
      ...options,
      mysqlAutoIncrement: "increaseOnly",
    }).sql,
    "",
  );
  await db.execute("DELETE FROM sem_parent");
  assert.deepEqual(await db.query("SELECT id FROM sem_child"), []);
  console.log(
    version,
    "raw DDL, generated expressions, counters and composite FKs passed",
  );
} finally {
  await db.execute("DROP TABLE IF EXISTS sem_inv");
  await db.execute("DROP TABLE IF EXISTS sem_child");
  await db.execute("DROP TABLE IF EXISTS sem_parent");
  await db.close();
}
