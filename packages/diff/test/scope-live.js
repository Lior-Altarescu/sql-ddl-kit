import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { previewDDL } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version },
  pg = dialect === "postgresql";
const execute = (input) =>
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
    { input, encoding: "utf8", stdio: "pipe" },
  ).trim();
function migrate(before, after) {
  const sql = previewDDL(before, after, target);
  assert.equal(previewDDL(before + sql, after, target), "");
  execute(sql);
}
execute("CREATE SCHEMA scope_a;CREATE SCHEMA scope_b;");
const base =
  "CREATE TABLE scope_a.users(id INT); CREATE TABLE scope_b.users(id INT);CREATE TABLE scope_b.orders(uid INT);";
execute(
  base +
    "INSERT INTO scope_a.users VALUES (42); INSERT INTO scope_b.users VALUES (43); INSERT INTO scope_b.orders VALUES (42);",
);
const next =
  base +
  "ALTER TABLE scope_b.orders ADD CONSTRAINT fk_user FOREIGN KEY(uid) REFERENCES scope_a.users(id);CREATE UNIQUE INDEX ux_user ON scope_a.users(id);CREATE UNIQUE INDEX ux_user ON scope_b.users(id);";
migrate(base, next);
assert.throws(
  () => execute("INSERT INTO scope_b.orders VALUES (43);"),
  /foreign key/i,
);
assert.equal(execute("SELECT uid FROM scope_b.orders;"), "42");
// An identically named child table references a different parent in each
// schema. Deferred keys must appear only after both sides of the cycle exist.
const cycle =
  "CREATE TABLE scope_a.links(id INT PRIMARY KEY,peer INT,CONSTRAINT link_a FOREIGN KEY(peer) REFERENCES scope_b.links(id));CREATE TABLE scope_b.links(id INT PRIMARY KEY,peer INT,CONSTRAINT link_b FOREIGN KEY(peer) REFERENCES scope_a.links(id));";
migrate("", cycle);
execute(
  "INSERT INTO scope_a.links VALUES (1,NULL);INSERT INTO scope_b.links VALUES (2,1);",
);
assert.throws(
  () => execute("INSERT INTO scope_a.links VALUES (3,1);"),
  /foreign key/i,
);
migrate(cycle, "");
assert.equal(
  execute(
    "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema IN ('scope_a','scope_b') AND table_name='links';",
  ),
  "0",
);
if (pg) {
  const a =
    "CREATE TABLE scope_a.src(x INT); CREATE TABLE scope_b.src(x INT); CREATE INDEX occupied ON scope_a.src(x);CREATE INDEX occupied ON scope_b.src(x);";
  const b = a.replace(
    "CREATE INDEX occupied ON scope_a.src(x);",
    "CREATE TABLE scope_a.occupied(x INT);",
  );
  execute(a + "INSERT INTO scope_a.src VALUES (1);");
  assert.throws(
    () => execute("CREATE TABLE scope_a.occupied(x INT);"),
    /already exists/,
  );
  migrate(a, b);
  assert.equal(
    execute(
      "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='scope_b' AND indexname='occupied';",
    ),
    "1",
  );
  migrate(b, a);
  assert.equal(execute("SELECT x FROM scope_a.src;"), "1");
} else {
  const shared =
    "CREATE TABLE scope_a.fresh(x INT, INDEX by_x(x)); CREATE TABLE scope_a.old_records(x INT, INDEX by_x(x)); CREATE TABLE scope_a.parent(id INT PRIMARY KEY);";
  execute(
    shared +
      "INSERT INTO scope_a.parent VALUES(1);INSERT INTO scope_a.fresh VALUES(1);INSERT INTO scope_a.old_records VALUES(1);",
  );
  for (const def of [
    "FOREIGN KEY(x) REFERENCES scope_a.parent(id)",
    "CHECK(x>0)",
  ]) {
    const source =
      "ALTER TABLE scope_a.old_records ADD CONSTRAINT reuse_name " + def + ";";
    const desired =
      "ALTER TABLE scope_a.fresh ADD CONSTRAINT reuse_name " + def + ";";
    execute(source);
    assert.throws(() => execute(desired), /duplicate/i);
    migrate(shared + source, shared + desired);
    assert.throws(
      () => execute("INSERT INTO scope_a.fresh VALUES(-1);"),
      /foreign key|check constraint/i,
    );
    migrate(shared + desired, shared);
  }
  assert.equal(execute("SELECT x FROM scope_a.fresh;"), "1");
}
console.log(
  dialect,
  version,
  "cross-schema keys, name reuse and cycles passed",
);
