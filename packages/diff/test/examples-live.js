import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { editions } from "../examples/editions.js";
import { editionApi } from "../examples/edition-api.mjs";
import { preflight } from "../examples/preflight.mjs";
import { review } from "../examples/review.mjs";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql",
  target = { dialect, version };
const db = connectSession(id, pg, pg ? "postgres" : "ddl_test");
try {
  const { before } = editions(target);
  const { validate, plan } = editionApi(target);
  const valid = {
    book_id: 7,
    attributes: { format: "Paperback", nested: { tags: ["schema"] } },
  };
  const payloads = [
    [valid, true],
    [{ ...valid, attributes: { format: "a" } }, true],
    [{ ...valid, id: 9 }, false],
    [{ ...valid, edition_code: "injected" }, false],
    [{ ...valid, book_id: 2147483648 }, false],
    [{ book_id: 1 }, false],
    [{ ...valid, attributes: { format: 9 } }, false],
    [{ ...valid, attributes: { format: "" } }, false],
    [{ ...valid, attributes: {} }, false],
    [{ ...valid, attributes: null }, false],
  ];
  for (const [input, expected] of payloads)
    assert.equal(validate(input), expected, JSON.stringify(input));
  if (pg) await db.execute("CREATE EXTENSION pgcrypto");
  await db.execute(before);
  await db.execute(
    `INSERT INTO editions(book_id,attributes) VALUES(7,'{"format":"Paperback","nested":{"tags":["schema"]}}')`,
  );
  const row = async () => await db.query("SELECT edition_code FROM editions");
  const expected = [
    { edition_code: createHash("sha256").update("paperback").digest("hex") },
  ];
  assert.deepEqual(await row(), expected);
  const columns = () =>
    db.query(
      pg
        ? "SELECT indexdef FROM pg_indexes WHERE tablename='editions' AND indexname='idx_book_edition'"
        : "SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index) AS indexdef FROM information_schema.statistics WHERE table_schema=database() AND table_name='editions' AND index_name='idx_book_edition' GROUP BY index_name",
    );
  assert.deepEqual(await columns(), []);
  await db.execute(plan.sql);
  assert.match((await columns())[0].indexdef, /book_id, ?edition_code/);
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
