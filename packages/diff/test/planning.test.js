import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate } from "sql-ddl-kit";
import { compareStructure, orderChanges } from "../dist/structure.js";
import { splitDeferredKeys } from "../dist/planning.js";
const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
const cycle = `
 CREATE TABLE root(id INT PRIMARY KEY);
 CREATE TABLE a(id INT PRIMARY KEY, rid INT, b_id INT,
   CONSTRAINT a_root FOREIGN KEY(rid) REFERENCES root(id),
   CONSTRAINT a_b FOREIGN KEY(b_id) REFERENCES b(id) ON DELETE SET NULL);
 CREATE TABLE b(id INT PRIMARY KEY, a_id INT,
   CONSTRAINT b_a FOREIGN KEY(a_id) REFERENCES a(id));
 CREATE TABLE leaf(id INT PRIMARY KEY, aid INT, CONSTRAINT leaf_a FOREIGN KEY(aid) REFERENCES a(id));`;
const plan = (a, b, target) => {
  const changes = orderChanges(compareStructure(a, b), a, b);
  return { ...splitDeferredKeys(a, b, changes, target), changes };
};
for (const target of [pg, mysql]) {
  const model = (sql) => buildSchema(sql, target);
  test(
    target.dialect +
      " splits only mutually dependent keys, preserving acyclic dependencies and actions",
    () => {
      const before = model(""),
        after = model(cycle);
      const { prefix, suffix, tables, changes } = plan(before, after, target);
      assert.equal(prefix, "");
      assert.equal(tables[0], after.tables[0]);
      assert.equal(tables[3], after.tables[3]);
      assert.equal(after.tables[1].constraints.length, 2);
      assert.equal(tables[1].constraints.length, 1);
      assert.match(suffix, /ON DELETE SET NULL/);
      assert.equal(suffix.split("ALTER TABLE").length, 3);
      assert.doesNotMatch(suffix, /a_root|leaf_a/);
      const position = (n) => changes.findIndex((c) => c.table[0] === n);
      assert.ok(
        position("root") < position("a") && position("a") < position("leaf"),
      );
      const ddl = generate(tables, target) + suffix;
      assert.deepEqual(compareStructure(model(ddl), after), []);
      const removal = plan(after, before, target);
      assert.equal(removal.suffix, "");
      assert.equal(removal.prefix.split("ALTER TABLE").length, 3);
      assert.match(
        removal.prefix,
        target === pg ? /DROP CONSTRAINT/ : /DROP FOREIGN KEY/,
      );
      const dropSQL = removal.changes
        .map((c) => "DROP TABLE " + c.table[0] + ";")
        .join("");
      assert.equal(model(ddl + removal.prefix + dropSQL).tables.length, 0);
      assert.deepEqual(plan(after, after, target).tables, after.tables);
    },
  );
  test(
    target.dialect +
      " removes a mixed cycle without guessing server-generated FK names",
    () => {
      const after = model(cycle.replace("CONSTRAINT a_b ", ""));
      const removal = plan(after, model(""), target);
      assert.match(removal.prefix, /b_a/);
      assert.equal(removal.prefix.split("ALTER TABLE").length, 2);
      assert.throws(
        () =>
          plan(
            model(
              cycle
                .replace("CONSTRAINT a_b ", "")
                .replace("CONSTRAINT b_a ", ""),
            ),
            model(""),
            target,
          ),
        /Cyclic/,
      );
    },
  );
}
test("column-level and multi-table cycles are separated from unrelated keys", () => {
  const sql =
    "CREATE TABLE a(id INT PRIMARY KEY, x INT REFERENCES b(id));CREATE TABLE b(id INT PRIMARY KEY,x INT REFERENCES c(id));CREATE TABLE c(id INT PRIMARY KEY, x INT REFERENCES a(id));";
  const a = buildSchema("", pg),
    b = buildSchema(sql, pg);
  const { tables, suffix } = plan(a, b, pg);
  assert.equal(suffix.split("ALTER TABLE").length, 4);
  assert.deepEqual(
    compareStructure(buildSchema(generate(tables, pg) + suffix, pg), b),
    [],
  );
});
test("a self reference can depend on an independently created unique index", () => {
  const a = buildSchema("", pg);
  const b = buildSchema(
    "CREATE TABLE t(id INT,pid INT,CONSTRAINT fk FOREIGN KEY(pid) REFERENCES t(id));CREATE INDEX normal ON t(pid); CREATE UNIQUE INDEX uq ON t(id);",
    pg,
  );
  const { suffix, tables } = plan(a, b, pg);
  assert.match(suffix, /ADD CONSTRAINT "fk"/);
  assert.deepEqual(
    compareStructure(
      buildSchema(generate([...tables, ...b.indexes], pg) + suffix, pg),
      b,
    ),
    [],
  );
  assert.equal(plan(b, a, pg).prefix, "");
  const self = buildSchema(
    "CREATE TABLE t(id INT PRIMARY KEY, pid INT,CONSTRAINT fk FOREIGN KEY(pid) REFERENCES t(id));",
    pg,
  );
  assert.equal(plan(a, self, pg).suffix, "");
});
