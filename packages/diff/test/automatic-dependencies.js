// Check explicit mappings in both directions against the database's own
// dependency tracking. Keep these independent of the parser's replay.
import assert from "node:assert/strict";
import { SchemaDiff, diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const config = { dialect, version };
const db = connectSession(id, pg, pg ? "postgres" : "ddl_test");
const base = "CREATE TABLE contacts(id INT PRIMARY KEY,email VARCHAR(100)";
const sources = [
  base + ",phone VARCHAR(30),CONSTRAINT pair_key UNIQUE(email,phone));",
  base +
    " UNIQUE);CREATE TABLE links(id INT PRIMARY KEY,ref VARCHAR(100),CONSTRAINT fk FOREIGN KEY(ref) REFERENCES contacts(email));",
  base + ",g VARCHAR(100) GENERATED ALWAYS AS (lower(email)) STORED);",
];
try {
  const comparator = new SchemaDiff(config);
  const before = "CREATE TABLE single_col(email VARCHAR(100));";
  const after = before.replace("email", "email_address");
  const replacement = comparator.compare(before, after);
  assert.match(replacement.sql, /DROP COLUMN .*?, ADD COLUMN/);
  await db.execute(before + "INSERT INTO single_col VALUES ('stored');");
  if (pg) {
    const invalid = comparator.compare(
      before,
      after.replace("(100)", "(100) NOT NULL"),
    );
    await assert.rejects(db.execute(invalid.sql), /null values/i);
    assert.deepEqual(await db.query("SELECT email FROM single_col"), [
      { email: "stored" },
    ]);
  }
  if (pg) {
    // Two visible columns can exhaust the physical column limit after
    // enough drops. Reproduce that history without 1,598 round trips.
    const cols = Array.from({ length: 1598 }, (_, i) => "d" + i);
    await db.execute(
      "CREATE TABLE slots(id INT,email TEXT," +
        cols.map((c) => c + " INT").join(",") +
        ");ALTER TABLE slots " +
        cols.map((c) => "DROP COLUMN " + c).join(",") +
        ";INSERT INTO slots VALUES(1,'kept');",
    );
    const source = "CREATE TABLE slots(id INT,email TEXT);";
    const plan = comparator.compare(
      source,
      source.replace("email", "email_address"),
    );
    assert.ok(
      plan.risk.changes.some((c) => c.reasons.some((r) => r.includes("1,600"))),
    );
    await assert.rejects(db.execute(plan.sql), /1600 columns/);
    assert.deepEqual(await db.query("SELECT email FROM slots"), [
      { email: "kept" },
    ]);
  }
  await db.execute(replacement.sql);
  assert.deepEqual(await db.query("SELECT email_address FROM single_col"), [
    { email_address: null },
  ]);
  const casePlan = comparator.compare(
    after,
    after.replace("email_address", pg ? '"Email_address"' : "Email_address"),
  );
  assert.equal(casePlan.risk.level, "critical");
  await db.execute(
    "UPDATE single_col SET email_address='stored';" + casePlan.sql,
  );
  assert.deepEqual(
    await db.query(
      "SELECT " +
        (pg ? '"Email_address"' : "Email_address") +
        " AS v FROM single_col",
    ),
    [{ v: null }],
  );
  console.log(
    dialect,
    version,
    "single column replacements and case changes passed",
  );
  for (const [i, src] of sources.entries()) {
    const dest = src
      .replaceAll("email", "email_address")
      .replaceAll("phone", "phone_number");
    if (i === 2 && !pg) continue;
    const renames = (i === 0 ? ["email", "phone"] : ["email"]).map((from) => ({
      object: "column",
      table: ["contacts"],
      from,
      to: from === "email" ? "email_address" : "phone_number",
    }));
    const plan = diffSchemas(src, dest, config, { renames });
    assert.ok(plan.rollbackSQL);
    assert.doesNotMatch(plan.sql, /DROP|ADD COLUMN/);
    await db.execute(
      "DROP TABLE IF EXISTS links;DROP TABLE IF EXISTS contacts;" +
        src +
        "INSERT INTO contacts(id,email" +
        (i === 0 ? ",phone" : "") +
        ") VALUES(1,'ABC'" +
        (i === 0 ? ",'123'" : "") +
        ");" +
        (i === 1 ? "INSERT INTO links VALUES(1,'ABC');" : ""),
    );
    for (const [sql, col, phone] of [
      [plan.sql, "email_address", "phone_number"],
      [plan.rollbackSQL, "email", "phone"],
    ]) {
      await db.execute(sql);
      const expr = i === 0 ? phone : i === 1 ? "links.ref" : "g";
      const join = i === 1 ? " JOIN links ON links.ref=contacts." + col : "";
      assert.deepEqual(
        await db.query(
          "SELECT " + col + " AS a," + expr + " AS b FROM contacts" + join,
        ),
        [{ a: "ABC", b: ["123", "ABC", "abc"][i] }],
      );
      if (i === 0)
        await assert.rejects(
          db.execute("INSERT INTO contacts VALUES(2,'ABC','123');"),
          /duplicate|1062/i,
        );
      if (i === 1)
        await assert.rejects(
          db.execute("INSERT INTO links VALUES(2,'missing');"),
          /foreign key|1452/i,
        );
    }
  }
  console.log(
    dialect,
    version,
    "explicit renames and inverses preserve composite uniqueness, foreign keys and generated column safeguards",
  );
} finally {
  await db.close();
}
