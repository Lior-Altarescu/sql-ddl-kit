import assert from "node:assert/strict";
import { generate, parse } from "sql-ddl-kit";
import {
  runPreflight,
  inspectMysqlProgress,
  introspectSchema,
  planDeployment,
} from "../dist/analysis.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "mysql");
const target = { dialect, version };
const schema = "ddl_test";
const open = () => connectSession(id, false, schema);
const admin = open();
const snapshot = () => introspectSchema(admin.query, target, schema);
const rows = () => admin.query("SELECT id, label FROM docs ORDER BY id");
try {
  await admin.execute(
    "CREATE TABLE docs(id INT PRIMARY KEY, label VARCHAR(80)) ENGINE=InnoDB",
  );
  await admin.execute("INSERT INTO docs VALUES(1,'same'),(2,'same')");
  const original = await rows();
  const before = await snapshot();
  const after =
    before.sql +
    "\nALTER TABLE docs ADD COLUMN flag INT; CREATE UNIQUE INDEX by_label ON docs(label);";
  const { forwardSQL: approvedSQL } = planDeployment(before, after, target);
  const inspect = async () =>
    inspectMysqlProgress(before, after, await snapshot(), target, {
      approvedSQL,
    });
  assert.equal((await inspect()).status, "initial");
  const statements = parse(approvedSQL, target).map((s) =>
    generate([s], target),
  );
  assert.equal(statements.length, 2);
  const db = open();
  try {
    await db.execute("START TRANSACTION");
    await db.execute(statements[0]);
    await assert.rejects(
      db.execute(statements[1]),
      /ERROR 1062.*Duplicate entry/,
    );
    await db.execute("ROLLBACK");
  } finally {
    await db.close();
  }
  assert.deepEqual(await inspect(), {
    status: "partial",
    matchedStatements: 1,
    totalStatements: 2,
  });
  assert.deepEqual(await rows(), original);
  await assert.rejects(
    admin.execute(statements[0]),
    /ERROR 1060.*Duplicate column/,
  );
  await admin.execute("CREATE TABLE unexpected(id INT)");
  assert.equal((await inspect()).status, "diverged");
  await admin.execute("DROP TABLE unexpected");
  // Resolve the conflict explicitly. A fresh catalog and data checks are
  // required even though the previous report identified a unique prefix.
  await admin.execute("UPDATE docs SET label='changed' WHERE id=2");
  const repaired = await rows();
  const current = await snapshot();
  assert.equal(
    (await runPreflight(current, after, target, admin.query)).status,
    "pass",
  );
  const remaining = planDeployment(current, after, target);
  assert.equal(parse(remaining.forwardSQL, target).length, 1);
  await admin.execute(remaining.forwardSQL);
  assert.equal((await inspect()).status, "complete");
  assert.deepEqual(await rows(), repaired);
  console.log(
    "MySQL",
    version,
    "implicit commit, duplicate failure, rollback, drift and reviewed recovery passed",
  );
} finally {
  await admin.close();
}
