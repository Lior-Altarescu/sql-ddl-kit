import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { documents } from "../examples/documents.js";
import { documentApi } from "../examples/document-api.mjs";
import { preflight } from "../examples/preflight.mjs";
import { review } from "../examples/review.mjs";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql",
  target = { dialect, version };
const db = connectSession(id, pg, pg ? "postgres" : "ddl_test");
try {
  const { before } = documents(target);
  const { validate, plan } = documentApi(target);
  const valid = {
    tenant_id: 7,
    metadata: { path: "/Docs", nested: { tags: ["schema"] } },
  };
  const payloads = [
    [valid, true],
    [{ ...valid, metadata: { path: "a" } }, true],
    [{ ...valid, id: 9 }, false],
    [{ ...valid, path_sha: "injected" }, false],
    [{ ...valid, tenant_id: 2147483648 }, false],
    [{ tenant_id: 1 }, false],
    [{ ...valid, metadata: { path: 9 } }, false],
    [{ ...valid, metadata: { path: "" } }, false],
    [{ ...valid, metadata: {} }, false],
    [{ ...valid, metadata: null }, false],
  ];
  for (const [input, expected] of payloads)
    assert.equal(validate(input), expected, JSON.stringify(input));
  if (pg) await db.execute("CREATE EXTENSION pgcrypto");
  await db.execute(before);
  await db.execute(
    `INSERT INTO documents(tenant_id,metadata) VALUES(7,'{"path":"/Docs","nested":{"tags":["schema"]}}')`,
  );
  const row = async () => await db.query("SELECT path_sha FROM documents");
  const expected = [
    { path_sha: createHash("sha256").update("/docs").digest("hex") },
  ];
  assert.deepEqual(await row(), expected);
  const columns = () =>
    db.query(
      pg
        ? "SELECT indexdef FROM pg_indexes WHERE tablename='documents' AND indexname='idx_tenant_path'"
        : "SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index) AS indexdef FROM information_schema.statistics WHERE table_schema=database() AND table_name='documents' AND index_name='idx_tenant_path' GROUP BY index_name",
    );
  assert.deepEqual(await columns(), []);
  await db.execute(plan.sql);
  assert.match((await columns())[0].indexdef, /tenant_id, ?path_sha/);
  assert.deepEqual(await row(), expected);
  await db.execute(plan.rollbackSQL);
  assert.deepEqual(await columns(), []);
  assert.deepEqual(await row(), expected);
  const accounts =
    "CREATE TABLE accounts(id INT PRIMARY KEY, label VARCHAR(64))" +
    (pg ? "" : " ENGINE=InnoDB") +
    ";";
  const after = accounts.replace("64)", "8) NOT NULL");
  assert.equal(review(accounts, accounts, target).sql, "");
  assert.match(review(accounts, "", target).sql, /^DROP TABLE/);
  const { sql } = review(accounts, after, target);
  assert.match(sql, /^ALTER TABLE/);
  assert.doesNotMatch(sql, /REWRITE|ALGORITHM|"(before|after)":/);
  await db.execute(accounts);
  await db.execute(
    "INSERT INTO accounts VALUES(1,NULL),(2,'123456789'),(3,'12345678')",
  );
  const inspect = () =>
    preflight(accounts, after, target, async (sql) => {
      assert.match(sql, /^SELECT /);
      return db.query(sql);
    });
  const failed = await inspect();
  assert.equal(failed.rows, "blocked");
  assert.deepEqual(
    failed.checks.map((c) => [c.kind, c.count]),
    [
      ["not-null", "1"],
      ["length", "1"],
    ],
  );
  await db.execute("UPDATE accounts SET label='repaired' WHERE id IN (1,2)");
  const fixed = await inspect();
  assert.equal(fixed.rows, "pass");
  assert.equal(fixed.sql, failed.sql);
  assert.equal(fixed.sql, sql);
  const file = async () =>
    (await db.query("SELECT pg_relation_filenode('accounts') AS id"))[0].id;
  const previous = pg && (await file());
  await db.execute(sql);
  if (pg) assert.notEqual(await file(), previous);
  const [column] = await db.query(
    "SELECT character_maximum_length AS width, is_nullable AS nullable FROM information_schema.columns WHERE table_name='accounts' AND column_name='label'",
  );
  assert.equal(Number(column.width), 8);
  assert.equal(column.nullable, "NO");
  assert.equal((await db.query("SELECT id FROM accounts")).length, 3);
  const source = pg
    ? "CREATE TABLE key_test(id INT PRIMARY KEY,v TEXT)"
    : "CREATE TABLE key_test(id INT AUTO_INCREMENT PRIMARY KEY,v INT)";
  const desired = pg
    ? "CREATE TABLE key_test(id INT PRIMARY KEY,v INT)"
    : "CREATE TABLE key_test(id INT AUTO_INCREMENT,v INT,PRIMARY KEY(id,v))";

  await db.execute(source);
  await db.execute("INSERT INTO key_test VALUES (1,'42')");
  await db.execute(review(source, desired, target).sql);
  assert.equal(
    Number((await db.query("SELECT v FROM key_test WHERE id=1"))[0].v),
    42,
  );
  const verify = pg
    ? "SELECT data_type AS result FROM information_schema.columns WHERE table_name='key_test' AND column_name='v'"
    : "SELECT COUNT(*) AS result FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='key_test' AND index_name='PRIMARY'";
  assert.equal(
    String((await db.query(verify))[0].result),
    pg ? "integer" : "2",
  );
  console.log(
    dialect,
    version,
    "10 payloads, SHA, standard index and rollback, unified diff, seeded key/type change, verified catalog and rows, 2 violations and repaired preflight passed",
  );
} finally {
  await db.close();
}
