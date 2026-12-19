import { verifyMigration } from "./sandbox.js";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { client } from "./introspect-client.js";
import { previewDDL, compareSchemas, planMigration } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql",
  target = { dialect, version };
const run = (input) =>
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
const createSandbox = async (role) => {
  const schema = "verify_" + role,
    what = pg ? "SCHEMA" : "DATABASE";
  run("CREATE " + what + " " + schema + ";");
  const local = (sql) =>
    run((pg ? "SET search_path=" : "USE ") + schema + ";" + sql);
  return {
    schema,
    query: client(id, dialect, schema),
    local,
    execute: async (sql) => {
      local(sql);
    },
    dispose: async () => {
      run("DROP " + what + " " + schema + (pg ? " CASCADE" : "") + ";");
    },
  };
};
const before =
  "CREATE TABLE records(id INT PRIMARY KEY, title VARCHAR(60), score INT);";
const after =
  "CREATE TABLE records(id INT PRIMARY KEY, label VARCHAR(80), score INT NOT NULL DEFAULT 3, CONSTRAINT positive CHECK (score>0)); CREATE INDEX ix_label ON records(label);";
const renames = [
  { object: "column", table: ["records"], from: "title", to: "label" },
];
const result = await verifyMigration(before, after, target, {
  createSandbox,
  renames,
  data: {
    seed: (db) => db.execute("INSERT INTO records VALUES (1,'preserved',9);"),
    check: async (db) =>
      db.local("SELECT label FROM records WHERE id=1 AND score=9;") ===
      "preserved",
  },
});
assert.equal(result.dataChecked, true);
assert.equal(result.verifiedTables, 1);
assert.deepEqual(
  compareSchemas(
    JSON.parse(JSON.stringify(result.observed)),
    result.desired,
    target,
  ),
  [],
);
assert.equal(previewDDL(result.observed, result.desired, target), "");
assert.ok(
  planMigration(result.observed, result.desired, target).changes.length === 0,
);
const wrongFactory = async (role) => {
  const db = await createSandbox(role);
  const execute = db.execute;
  if (role === "actual")
    db.execute = (sql) => execute(sql.replace("new_flag", "wrong_flag"));
  return db;
};
await assert.rejects(
  verifyMigration(
    before,
    before + "ALTER TABLE records ADD COLUMN new_flag INT;",
    target,
    { createSandbox: wrongFactory },
  ),
  /Catalog mismatch/,
);
if (!pg) {
  const src = "CREATE TABLE events(id INT PRIMARY KEY) ENGINE=InnoDB;";
  const dst =
    "CREATE TABLE events(id INT PRIMARY KEY) ENGINE=InnoDB COMMENT='migrated' PARTITION BY RANGE(id)(PARTITION p0 VALUES LESS THAN (10),PARTITION p1 VALUES LESS THAN MAXVALUE);";
  const sql = previewDDL(src, dst, target);
  run(src + "INSERT INTO events VALUES (42);" + sql);
  assert.equal(run("SELECT id FROM events PARTITION(p1);"), "42");
  assert.equal(
    run(
      "SELECT table_comment FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='events';",
    ),
    "migrated",
  );
  const noParts = dst.slice(0, dst.indexOf(" PARTITION BY")) + ";";
  run(previewDDL(dst, noParts, target));
  assert.equal(run("SELECT id FROM events;"), "42");
}
console.log(
  dialect,
  version,
  "two-schema verification, drift negative control and seeded row passed",
);
const indexAfter = before + "CREATE INDEX ix_records ON records(title);";
const checkRow = async (db) =>
  db.local("SELECT title FROM records WHERE id=7;") === "restorable";
const verificationOptions = {
  createSandbox,
  verifyRollback: true,
  data: {
    seed: (db) => db.execute("INSERT INTO records VALUES(7,'restorable',5);"),
    check: checkRow,
    checkRestored: checkRow,
  },
};
const verified = await verifyMigration(
  before,
  indexAfter,
  target,
  verificationOptions,
);
assert.ok(verified.rollbackChecked && verified.restoredDataChecked);
const corrupt = async (role) => {
  const db = await createSandbox(role),
    exec = db.execute;
  db.execute = async (sql) => {
    await exec(sql);
    if (sql.startsWith("DROP INDEX"))
      await exec("DELETE FROM records WHERE id=7;");
  };
  return db;
};
await assert.rejects(
  verifyMigration(before, indexAfter, target, {
    ...verificationOptions,
    createSandbox: corrupt,
  }),
  /Rollback data verification failed/,
);
console.log(
  dialect,
  version,
  "index build, rollback and row-loss negative control passed",
);
