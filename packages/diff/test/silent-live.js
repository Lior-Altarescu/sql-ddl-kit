import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");
const config = { dialect, version };
const source =
  "CREATE TABLE safe_contacts(id INT PRIMARY KEY,email VARCHAR(255), score INT)" +
  (pg ? "" : " ENGINE=InnoDB") +
  ";";
const desired = source.replace("email", "email_address");
const seed = "INSERT INTO safe_contacts VALUES(1,'example',NULL);";
try {
  await db.execute(source + seed);
  const rename = diffSchemas(source, desired, config, {
    renames: [
      {
        object: "column",
        table: ["safe_contacts"],
        from: "email",
        to: "email_address",
      },
    ],
  });
  await db.execute(rename.sql);
  assert.deepEqual(await db.query("SELECT email_address FROM safe_contacts"), [
    { email_address: "example" },
  ]);
  assert.ok(rename.rollbackSQL);
  await db.execute(rename.rollbackSQL);
  assert.deepEqual(await db.query("SELECT email FROM safe_contacts"), [
    { email: "example" },
  ]);
  const required = source.replace("score INT", "score INT NOT NULL");
  for (const sqlMode of pg
    ? [undefined]
    : ["STRICT_TRANS_TABLES", "STRICT_ALL_TABLES", "TRADITIONAL", ""]) {
    if (!pg) await db.execute("SET SESSION sql_mode='" + sqlMode + "'");
    const plan = diffSchemas(
      source,
      required,
      pg ? config : { ...config, sqlMode },
    );
    if (sqlMode === "") {
      assert.equal(plan.risk.level, "critical");
      assert.equal(plan.risk.changes[0].algorithm, "COPY");
      await assert.rejects(
        db.execute(plan.sql.replace(/;$/, ",ALGORITHM=INPLACE;")),
        /ALGORITHM=COPY/,
      );
      await db.execute(plan.sql);
      assert.deepEqual(await db.query("SELECT score FROM safe_contacts"), [
        { score: "0" },
      ]);
    } else {
      await assert.rejects(db.execute(plan.sql), /NULL/i);
      assert.deepEqual(await db.query("SELECT score FROM safe_contacts"), [
        { score: null },
      ]);
    }
  }
  console.log(
    dialect,
    version,
    "explicit rename, inverse and NULL handling verified",
  );
} finally {
  await db.close();
}
