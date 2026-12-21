import assert from "node:assert/strict";
import { SchemaDiff } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "mysql");
const diff = new SchemaDiff({ dialect, version });
const db = connectSession(id, false, "ddl_test");
const catalog = async () => [
  await db.query(
    "SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema=database() AND table_name='sequence_test' AND constraint_type='CHECK'",
  ),
  await db.query(
    "SELECT column_name,column_type,is_nullable,extra FROM information_schema.columns WHERE table_schema=database() AND table_name='sequence_test' ORDER BY ordinal_position",
  ),
  await db.query(
    "SELECT index_name,non_unique,column_name FROM information_schema.statistics WHERE table_schema=database() AND table_name='sequence_test' ORDER BY index_name,seq_in_index",
  ),
];
const base = "id INT,v INT";
const values = [
  "id INT AUTO_INCREMENT PRIMARY KEY,v INT",
  "id INT AUTO_INCREMENT PRIMARY KEY,v INT,CONSTRAINT ck_v CHECK(v>0)",
  "id INT AUTO_INCREMENT,v INT,PRIMARY KEY(id,v)",
  "id INT AUTO_INCREMENT,v INT,UNIQUE KEY ix(id)",
  "id INT AUTO_INCREMENT,v INT,INDEX ix(id,v)",
  "id INT,v INT,n INT AUTO_INCREMENT,PRIMARY KEY(n)",
  "id INT,v INT,n INT AUTO_INCREMENT,INDEX ix(n,v)",
];
const swaps = [
  [
    "id INT AUTO_INCREMENT PRIMARY KEY,v INT NOT NULL",
    "id INT AUTO_INCREMENT,v INT NOT NULL,KEY ix(id)",
  ],
  [
    "id INT AUTO_INCREMENT,v INT,PRIMARY KEY(id,v)",
    "id INT AUTO_INCREMENT,v INT,UNIQUE KEY ix(id,v)",
  ],
  [
    "id INT AUTO_INCREMENT,v INT,INDEX i(id)",
    "id INT AUTO_INCREMENT,v INT,INDEX ix(id,v)",
  ],
];
const pairs = [...values.map((columns) => [base, columns]), ...swaps];
const table = (columns) => "CREATE TABLE sequence_test(" + columns + ");";
try {
  for (const [original, columns] of pairs) {
    for (const [from, to] of [
      [original, columns],
      [columns, original],
    ]) {
      const source = table(from),
        desired = table(to);
      const { sql } = diff.compare(source, desired);
      assert.equal(sql.split(";").length, 2, sql);
      await db.execute("DROP TABLE IF EXISTS sequence_test;" + desired);
      const expected = await catalog();
      await db.execute(
        "DROP TABLE sequence_test;" +
          source +
          "INSERT INTO sequence_test(id,v) VALUES(7,8);" +
          sql,
      );
      assert.deepEqual(await catalog(), expected, sql);
      assert.deepEqual(await db.query("SELECT id,v FROM sequence_test"), [
        { id: "7", v: "8" },
      ]);
    }
  }
  console.log(
    dialect,
    version,
    pairs.length * 2,
    "AUTO_INCREMENT key transitions matched catalogs and preserved values",
  );
} finally {
  await db.close();
}
