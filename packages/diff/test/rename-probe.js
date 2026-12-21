// Explicit clauses are probes for the planner's predictions. The public
// comparator always emits standard DDL without execution hints.
import assert from "node:assert/strict";
import { SchemaDiff } from "../dist/index.js";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const client = new SchemaDiff({ dialect, version });
const db = connectSession(id, false, "ddl_test");
const table = (cols) =>
  "CREATE TABLE rename_test(id INT PRIMARY KEY," +
  cols +
  ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;";
async function seed(ddl) {
  await db.execute(
    "DROP TABLE IF EXISTS rename_test;" +
      ddl +
      "INSERT INTO rename_test(id,email) VALUES (1,'one');",
  );
}
try {
  const src = table("email VARCHAR(100) NOT NULL,age INT");
  for (const [desired, algorithm] of [
    [table("age INT,email VARCHAR(255) NOT NULL"), "INPLACE"],
  ]) {
    await seed(src);
    const plan = client.compare(src, desired);
    assert.equal(plan.risk.changes[0].algorithm, algorithm);
    assert.equal(plan.risk.changes[0].table_locks, "none");
    assert.doesNotMatch(plan.sql, /ALGORITHM|LOCK=/);
    await db.execute(
      plan.sql.slice(0, -1) +
        ", ALGORITHM=" +
        algorithm +
        (algorithm === "INPLACE" ? ",LOCK=NONE" : ""),
    );
    assert.equal(
      (await db.query("SELECT email AS v FROM rename_test"))[0].v,
      "one",
    );
  }
  for (const [dependency, error] of [
    ["g VARCHAR(100) GENERATED ALWAYS AS (LOWER(email)) STORED", /3108/],
    ["INDEX ix ((LOWER(email)))", /3837/],
    ["CONSTRAINT v CHECK (length(email)>0)", /3959/],
  ]) {
    const a = table("email VARCHAR(100)," + dependency);
    await seed(a);
    const plan = client.compare(a, a.replaceAll("email", "email_address"));
    assert.match(plan.sql, /DROP COLUMN/);
    assert.match(plan.sql, /ADD COLUMN/);
    assert.equal(plan.risk.level, "critical");
    assert.equal(plan.identical, false);
    await assert.rejects(
      db.execute(
        "ALTER TABLE rename_test RENAME COLUMN email TO email_address",
      ),
      error,
    );
    assert.equal(
      (await db.query("SELECT email AS v FROM rename_test"))[0].v,
      "one",
    );
    await db.execute(plan.sql);
    assert.deepEqual(
      await db.query("SELECT email_address AS v FROM rename_test"),
      [{ v: null }],
    );
  }
  console.log(
    dialect,
    version,
    "move algorithm and three dependency replacements verified",
  );
} finally {
  await db.close();
}
