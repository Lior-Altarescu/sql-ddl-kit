import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planDeployment,
  previewDDL,
  compareSchemas,
} from "../dist/analysis.js";
const a = "CREATE TABLE docs(id INT PRIMARY KEY, title VARCHAR(50));";
const b = a + "CREATE INDEX ix ON docs(title);";
for (const target of [
  { dialect: "postgresql", version: "19" },
  { dialect: "mysql", version: "26.10" },
]) {
  test(
    target.dialect +
      " rollback for a complete change, never a destructive inverse",
    () => {
      const p = planDeployment(a, b, target);
      assert.ok(!("strategy" in p || "execution" in p));
      assert.deepEqual(
        compareSchemas(a + p.forwardSQL + p.rollbackSQL, a, target),
        [],
      );
      assert.equal(planDeployment(a, a, target).rollbackSQL, "");
      const add = planDeployment(
        a,
        a + "ALTER TABLE docs ADD COLUMN x INT;",
        target,
      );
      assert.equal(add.rollbackSQL, null);
      assert.ok(add.rollbackReason);
      const renamed =
        "CREATE TABLE articles(id INT PRIMARY KEY, label VARCHAR(50));";
      const r = planDeployment(a, renamed, target, {
        renames: [
          { object: "table", from: ["docs"], to: ["articles"] },
          { object: "column", table: ["docs"], from: "title", to: "label" },
        ],
      });
      assert.equal(previewDDL(a + r.forwardSQL + r.rollbackSQL, a, target), "");
      const col = planDeployment(a, a.replace("title", "label"), target, {
        renames: [
          { object: "column", table: ["docs"], from: "title", to: "label" },
        ],
      });
      assert.match(col.rollbackSQL, /RENAME COLUMN/);
    },
  );
  test(
    target.dialect + " snapshots produce ordinary reversible indexes",
    () => {
      const src = {
        format: "sql-ddl-kit-diff/v1",
        schema: "public",
        sql: a,
        ...target,
      };
      const p = planDeployment(src, b, target);
      assert.match(p.forwardSQL, /^CREATE INDEX /);
      assert.match(p.rollbackSQL, /^DROP INDEX /);
      assert.doesNotMatch(
        p.forwardSQL + p.rollbackSQL,
        /ALGORITHM|LOCK=|CONCURRENTLY/,
      );
      assert.deepEqual(
        compareSchemas(a + p.forwardSQL + p.rollbackSQL, a, target),
        [],
      );
    },
  );
}
import { columnOrderQuery } from "../dist/analysis.js";
test("projection keeps physical order intact, including embedded quotes", () => {
  const t = { dialect: "postgresql" };
  assert.equal(
    columnOrderQuery(
      'create table "a.b"(id int, "n""m" text)',
      'create table "a.b"("n""m" text,id int)',
      t,
    ),
    'SELECT "n""m", "id" FROM "a.b";',
  );
  assert.equal(
    columnOrderQuery(
      a,
      "CREATE TABLE docs(title VARCHAR(50),id INT PRIMARY KEY);",
      { dialect: "mysql" },
    ),
    "SELECT `title`, `id` FROM `docs`;",
  );
  assert.throws(() => columnOrderQuery(a, b, t), /column order/);
});
test("atomic previews wrap both directions only for standard PostgreSQL", () => {
  const t = { dialect: "postgresql" };
  const plan = planDeployment(a, b, t, { transaction: true });
  for (const s of [plan.forwardSQL, plan.rollbackSQL])
    assert.match(s, /^BEGIN;\n.*\nCOMMIT;$/);
  assert.equal(planDeployment(a, a, t, { transaction: true }).forwardSQL, "");
  assert.equal(
    planDeployment("", a, t, { transaction: true }).rollbackSQL,
    null,
  );
  assert.throws(
    () => planDeployment(a, b, { dialect: "mysql" }, { transaction: true }),
    /Transaction/,
  );
});
test("MySQL covering indexes can replace an implicit foreign key index", () => {
  const t = { dialect: "mysql", version: "9.7" };
  const base =
    "CREATE TABLE p(id INT PRIMARY KEY); CREATE TABLE c(v INT,b INT,CONSTRAINT fk FOREIGN KEY(v) REFERENCES p(id));";
  const next = base + "CREATE INDEX ix ON c(v,b);";
  const p = planDeployment(base, next, t);
  assert.equal(p.rollbackSQL, null);
  assert.match(p.rollbackReason, /foreign key/);
  const ordinary = base + "CREATE INDEX ix ON c(b,v);";
  assert.ok(planDeployment(base, ordinary, t).rollbackSQL);
  const captured = base.replace("CONSTRAINT fk", "INDEX fk(v),CONSTRAINT fk");
  assert.equal(
    planDeployment(captured, captured + "CREATE INDEX ix ON c(v,b);", t)
      .rollbackSQL,
    null,
  );
});
