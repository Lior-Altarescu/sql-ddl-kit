import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { previewDDL } from "../dist/analysis.js";
const [id, dialect, version, mode] = process.argv.slice(2);
const target = { dialect, version },
  pg = dialect === "postgresql",
  vector = mode === "vector";
const query = (input) =>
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
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();

const cycle = `
 CREATE TABLE cycle_a(id INT PRIMARY KEY, b_id INT, CONSTRAINT cycle_a_b FOREIGN KEY(b_id) REFERENCES cycle_b(id) ON DELETE SET NULL);
 CREATE TABLE cycle_b(id INT PRIMARY KEY, a_id INT, CONSTRAINT cycle_b_a FOREIGN KEY(a_id) REFERENCES cycle_a(id));`;
const install = previewDDL("", cycle, target);
assert.equal(previewDDL(install, cycle, target), "");
query(install);
assert.equal(
  query(
    "SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY' AND constraint_name IN ('cycle_a_b','cycle_b_a');",
  ),
  "2",
);
query(
  "INSERT INTO cycle_a VALUES(1,NULL);INSERT INTO cycle_b VALUES(1,1);UPDATE cycle_a SET b_id=1 WHERE id=1;",
);
assert.throws(() => query("INSERT INTO cycle_b VALUES(2,99);"), /foreign key/i);
query("DELETE FROM cycle_b WHERE id=1;");
assert.equal(query("SELECT count(*) FROM cycle_a WHERE b_id IS NULL;"), "1");
query(previewDDL(cycle, "", target));
assert.equal(
  query(
    "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('cycle_a','cycle_b');",
  ),
  "0",
);

const sql =
  (pg
    ? `CREATE SCHEMA plan_demo;
 ${vector ? "CREATE EXTENSION IF NOT EXISTS vector;" : ""}
 CREATE TYPE plan_demo.color AS ENUM ('red','blue');
 CREATE DOMAIN plan_demo.positive AS INT CHECK(VALUE>0);
 CREATE SEQUENCE plan_demo.seq START WITH 5;
 CREATE TABLE plan_demo.docs(id plan_demo.positive, color plan_demo.color${vector ? ", embedding vector(3)" : ""});`
    : "CREATE DATABASE plan_demo;CREATE TABLE plan_demo.docs(id INT, color ENUM('red','blue'));") +
  `
 CREATE VIEW plan_demo.red AS SELECT id FROM plan_demo.docs WHERE color='red';
 CREATE VIEW plan_demo.source AS SELECT id FROM plan_demo.red;`;
const ddl = previewDDL("", sql, target);
assert.equal(previewDDL(ddl, sql, target), "");
query(ddl);
query("INSERT INTO plan_demo.docs(id,color) VALUES(1,'red'),(2,'blue');");
assert.equal(query("SELECT id FROM plan_demo.source;"), "1");
if (pg) {
  assert.equal(query("SELECT nextval('plan_demo.seq');"), "5");
  assert.throws(
    () => query("INSERT INTO plan_demo.docs(id,color) VALUES(-2,'red');"),
    /violates check/,
  );
}
if (vector) {
  query(
    "INSERT INTO plan_demo.docs(id,color,embedding) VALUES(3,'red','[1,2,3]');",
  );
  assert.equal(
    query("SELECT embedding FROM plan_demo.docs WHERE id=3;"),
    "[1,2,3]",
  );
}
console.log(
  dialect,
  version,
  "cyclic FKs, constraints and nested views passed",
  vector ? "with vector" : "",
);
