import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, generate, buildSchema } from "../dist/index.js";
import { expressionTargets } from "./expression-targets.js";
for (const db of expressionTargets)
  test(
    db.dialect +
      " " +
      db.version +
      " generated expression replay and dependency graph",
    () => {
      const pg = db.dialect === "postgresql";
      const change =
        "alter table t alter column g set expression as (coalesce(y, 0) + 1)";
      const init =
        "create table t(x int,y int,g int generated always as (X) stored);";
      const deps = (sql) => buildSchema(sql, db).dependencyGraph;
      const g = deps(init);
      assert.deepEqual(
        g.dependentsOf(g.column("t", "x").id).map((n) => n.name),
        ["g"],
      );
      if (!pg) {
        assert.throws(() => parse(change, db));
        return;
      }
      const sql = generate(parse(init + change, db), db);
      const col = buildSchema(sql, db).tables[0].columns[2];
      assert.equal(col.constraints[0].storage, "stored");
      assert.equal(col.constraints[0].expression, 'coalesce("y", 0) + 1');
      const h = deps(sql);
      assert.equal(h.dependentsOf(h.column("t", "x").id).length, 0);
      assert.deepEqual(
        h
          .dependentsOf(h.column("t", "y").id)
          .map((n) => n.name)
          .sort(),
        ["coalesce", "g"],
      );
      assert.throws(
        () => deps("create table t(g int);" + change),
        /Missing Generated/,
      );
      assert.throws(() => parse(change.replace("as (", "("), db));
    },
  );
test("MySQL MODIFY and CHANGE retain multiple inline CHECKs until explicitly dropped", () => {
  const sql =
    "CREATE TABLE t(x int constraint pos check (x>0) constraint cap check (x<10));" +
    "ALTER TABLE t MODIFY COLUMN x BIGINT; ALTER TABLE t CHANGE COLUMN x x BIGINT NOT NULL; ALTER TABLE t DROP CHECK cap;";
  const model = buildSchema(sql, { dialect: "mysql" });
  const qty = model.tables[0].columns[0];
  assert.equal(qty.name, "x");
  assert.deepEqual(
    qty.constraints.map((c) => c.kind),
    ["NotNull", "Check"],
  );
  assert.equal(qty.constraints[1].tree.left.name[0], "x");
});

test("MySQL rejects checked column renames until the referencing check is dropped", () => {
  const db = { dialect: "mysql" };
  const ddl = "CREATE TABLE t(x INT,y INT, CONSTRAINT ck CHECK (ABS(X) > 0));";
  for (const rename of ["RENAME COLUMN x TO z", "CHANGE COLUMN x z INT"]) {
    assert.throws(
      () => buildSchema(ddl + "ALTER TABLE t " + rename, db),
      /CHECK constraint/,
    );
    assert.doesNotThrow(() =>
      buildSchema(
        ddl + "ALTER TABLE t DROP CHECK ck; ALTER TABLE t " + rename,
        db,
      ),
    );
  }
  assert.doesNotThrow(() =>
    buildSchema(ddl + "ALTER TABLE t RENAME COLUMN y TO z", db),
  );
});
