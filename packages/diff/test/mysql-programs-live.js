import assert from "node:assert/strict";
import { connectSession } from "./session.js";
import {
  introspectMysqlCatalog,
  planMysqlPrograms,
  diffSchemas,
} from "../dist/index.js";
const [id, dialect, version] = process.argv.slice(2);
const db = connectSession(id, false, "ddl_test");
const target = { dialect, version };
const read = () => introspectMysqlCatalog(db.query, target, "ddl_test");
const cleanup = async () => {
  for (const sql of [
    "DROP VIEW IF EXISTS sem_v",
    "DROP EVENT IF EXISTS sem_event",
    "DROP PROCEDURE IF EXISTS sem_proc",
    "DROP FUNCTION IF EXISTS sem_fn",
    "DROP TABLE IF EXISTS sem_prog",
  ])
    await db.execute(sql);
};
try {
  await cleanup();
  await db.execute("CREATE TABLE sem_prog(id INT PRIMARY KEY, n INT)");
  await db.execute("CREATE VIEW sem_v AS SELECT id FROM sem_prog");
  await db.execute("CREATE PROCEDURE sem_proc() SELECT 1");
  await db.execute(
    "CREATE FUNCTION sem_fn(i INT) RETURNS INT DETERMINISTIC RETURN i+1",
  );
  await db.execute(
    "CREATE EVENT sem_event ON SCHEDULE EVERY 1 DAY DISABLE DO SELECT 1",
  );
  await db.execute(
    "CREATE TRIGGER sem_a BEFORE INSERT ON sem_prog FOR EACH ROW SET NEW.n=NEW.n+1",
  );
  await db.execute(
    "CREATE TRIGGER sem_b BEFORE INSERT ON sem_prog FOR EACH ROW SET NEW.n=NEW.n*2",
  );
  const initial = await read();
  assert.equal(initial.programs.length, 5);
  assert.equal(diffSchemas(initial.snapshot, initial.snapshot, target).sql, "");
  assert.equal(planMysqlPrograms(initial.programs, []).identical, true);
  await db.execute("DROP TRIGGER sem_a");
  await db.execute(
    "CREATE TRIGGER sem_a BEFORE INSERT ON sem_prog FOR EACH ROW PRECEDES sem_b SET NEW.n=NEW.n+3",
  );
  const changed = await read();
  const plan = planMysqlPrograms(changed.programs, initial.programs);
  assert.equal(plan.drops.length, 2);
  for (const sql of plan.drops) await db.execute(sql);
  for (const p of plan.creates) await db.execute(p.create);
  assert.equal(
    planMysqlPrograms((await read()).programs, initial.programs).identical,
    true,
  );
  await db.execute("INSERT INTO sem_prog VALUES(1,2)");
  assert.deepEqual(await db.query("SELECT n FROM sem_prog"), [{ n: "6" }]);
  console.log(version, "programs and trigger order passed");
} finally {
  await cleanup();
  await db.close();
}
