// Exercise the public API on server-produced DDL, including serialized snapshots.
import assert from "node:assert/strict";
import { DDLKit } from "sql-ddl-kit";
import {
  SchemaDiff,
  diff,
  diffSchemas,
  introspectSchema,
  readSnapshot,
} from "sql-ddl-kit-diff";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const config = { dialect, version };
const schema = "contract_probe";
const db = connectSession(id, pg, "ddl_test");
async function snapshot() {
  const result = await introspectSchema(db.query, config, schema);
  return JSON.parse(JSON.stringify(result));
}
try {
  await db.execute(
    "CREATE SCHEMA " +
      schema +
      "; " +
      (pg ? "SET search_path TO " : "USE ") +
      schema,
  );
  await db.execute(
    "CREATE TABLE contacts(id INT PRIMARY KEY,email VARCHAR(80) NOT NULL); INSERT INTO contacts VALUES(1,'a@example.test')",
  );
  const source = await snapshot();
  await db.execute("CREATE INDEX by_email ON contacts(email)");
  const desired = await snapshot();
  const currentSQL = readSnapshot(source, config),
    desiredSQL = readSnapshot(desired, config);
  const client = new SchemaDiff(config);
  const kit = new DDLKit(config).use(diff);
  const before = kit.buildSchema(currentSQL),
    after = kit.buildSchema(desiredSQL);
  const plan = client.compare(currentSQL, desiredSQL);
  assert.ok(plan.sql && plan.rollbackSQL);
  assert.equal(plan.identical, false);
  assert.equal(plan.risk.changes.length, 1);
  for (const other of [
    diffSchemas(source, desired, config),
    kit.diff(source, after),
    kit.diff(before, desired),
    kit.diff(before, after),
    kit.diff(currentSQL, desiredSQL),
  ]) {
    assert.deepEqual(other, plan);
  }
  const rows = await db.query("SELECT * FROM contacts");
  assert.equal(rows.length, 1);
  for (const [sql, expected] of [
    [plan.rollbackSQL, source],
    [plan.sql, desired],
  ]) {
    await db.execute(sql);
    const actual = await snapshot();
    assert.deepEqual(actual, expected);
    assert.deepEqual(await db.query("SELECT * FROM contacts"), rows);
    assert.deepEqual(kit.diff(actual, expected), {
      identical: true,
      sql: "",
      risk: { level: null, changes: [] },
      rollbackSQL: "",
    });
  }
  console.log(
    dialect,
    version,
    "public API, catalog snapshots, rollback, reapply and retained data passed",
  );
} finally {
  await db.close();
}
