import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { previewDDL, compareSchemas } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version },
  pg = dialect === "postgresql";
const run = (sql) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-NBr", "-uroot", "ddl_test"]),
    ],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
const migrate = (from, to) => {
  const migration = previewDDL(from, to, target);
  assert.doesNotMatch(migration, /CASCADE/i);
  assert.deepEqual(compareSchemas(from + migration, to, target), []);
  run(migration);
  return migration;
};
const base = "CREATE TABLE obj_source(id INT PRIMARY KEY);";
const start =
  base +
  "CREATE VIEW obj_parent AS SELECT id FROM obj_source WHERE id>1;CREATE VIEW obj_child AS SELECT id FROM obj_parent;";
const end = start.replace("id>1", "id>2");
run(start + "INSERT INTO obj_source VALUES(1),(2),(3);");
assert.equal(run("SELECT count(*) FROM obj_child;"), "2");
assert.match(migrate(start, end), /CREATE OR REPLACE/);
assert.equal(run("SELECT count(*) FROM obj_child;"), "1");
const widened = end.replace(
  "id INT PRIMARY KEY",
  "id INT PRIMARY KEY, label VARCHAR(30)",
);
const add = previewDDL(end, widened, target);
assert.match(add, /ADD COLUMN/);
run(add + "UPDATE obj_source SET label='retained' WHERE id=3;");
assert.equal(run("SELECT id FROM obj_child;"), "3");
const expanded = widened.replace(
  "id FROM obj_source",
  "id,label FROM obj_source",
);
assert.match(migrate(widened, expanded), /CREATE OR REPLACE/);
assert.equal(run("SELECT label FROM obj_parent;"), "retained");
assert.equal(run("SELECT id FROM obj_child;"), "3");
assert.throws(() => previewDDL(expanded, widened, target), /Altering view/);
assert.match(
  migrate(
    expanded,
    base.replace("id INT PRIMARY KEY", "id INT PRIMARY KEY, label VARCHAR(30)"),
  ),
  /obj_child.*\nDROP VIEW .*obj_parent/,
);
assert.equal(run("SELECT count(*) FROM obj_source;"), "3");
run("DROP TABLE obj_source;");
if (pg) {
  const foo =
    "CREATE TYPE obj_color AS ENUM('red','blue');CREATE DOMAIN obj_positive AS INT CHECK(VALUE>0);CREATE SEQUENCE obj_serial START WITH 7;";
  const bar = foo.replace("'blue'", "'green'").replace("VALUE>0", "VALUE>1");
  run(foo);
  assert.equal(run("SELECT nextval('obj_serial');"), "7");
  const same = foo.replace("START WITH 7", "start 007 OWNED BY NONE");
  assert.equal(previewDDL(foo, same, target), "");
  migrate(foo, bar);
  assert.equal(run("SELECT nextval('obj_serial');"), "8");
  assert.equal(run("SELECT 'green'::obj_color;"), "green");
  assert.throws(() => run("SELECT 1::obj_positive;"), /violates check/);
  const used =
    bar +
    "CREATE DOMAIN obj_sub AS obj_positive;CREATE TABLE obj_dependent(amount obj_sub, color obj_color);";
  run(used.slice(bar.length));
  assert.throws(
    () => previewDDL(used, used.replace("'green'", "'blue'"), target),
    /referenced enum/,
  );
  migrate(used, "");
  assert.equal(
    run(
      "SELECT count(*) FROM pg_type WHERE typname IN ('obj_positive','obj_color','obj_sub');",
    ),
    "0",
  );
  assert.equal(run("SELECT to_regclass('obj_serial') IS NULL;"), "t");
}
console.log(
  dialect,
  version,
  "non-table changes, dependency order and retained rows passed",
);
