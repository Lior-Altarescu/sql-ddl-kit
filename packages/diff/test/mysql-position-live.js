import assert from "node:assert/strict";
import { connectSession } from "./session.js";
import { SchemaDiff } from "../dist/index.js";
const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "mysql");
const db = connectSession(id, false, "ddl_test");
const target = { dialect, version };
function* permutations(list) {
  if (!list.length) yield [];
  for (const name of list)
    for (const rest of permutations(list.filter((x) => x !== name)))
      yield [name, ...rest];
}
const source =
  "CREATE TABLE move_test(id INT PRIMARY KEY,email VARCHAR(100) NOT NULL,age INT,zip INT,level_code INT, INDEX ix_mail(email)) ENGINE=InnoDB;";
const columns = [
  "id INT PRIMARY KEY",
  "email VARCHAR(255) NOT NULL",
  "age INT",
  "zip INT",
  "level_code INT",
];
const planner = new SchemaDiff(target);
async function catalog() {
  return [
    await db.query(
      "SELECT column_name,column_type,is_nullable,ordinal_position FROM information_schema.columns WHERE table_schema=database() AND table_name='move_test' ORDER BY ordinal_position",
    ),
    await db.query(
      "SELECT index_name,column_name,seq_in_index FROM information_schema.statistics WHERE table_schema=database() AND table_name='move_test' ORDER BY index_name,seq_in_index",
    ),
    await db.query("SELECT * FROM move_test"),
  ];
}
const create = async (ddl, email) =>
  db.execute(
    "DROP TABLE IF EXISTS move_test;" +
      ddl +
      "INSERT INTO move_test(id," +
      email +
      ",age,zip,level_code) VALUES(42,'a@example.org',37,123,3);",
  );
try {
  let count = 0;
  for (const names of permutations(columns)) {
    const desired =
      "CREATE TABLE move_test(" +
      names.join(",") +
      ", INDEX ix_mail(email)) ENGINE=InnoDB;";
    const { sql } = planner.compare(source, desired);
    assert.match(sql, /MODIFY COLUMN .email./);
    assert.doesNotMatch(sql, /DROP COLUMN|ADD COLUMN/);
    await create(desired, "email");
    const expected = await catalog();
    await create(source, "email");
    await db.execute(sql);
    assert.deepEqual(await catalog(), expected, sql);
    count++;
  }
  assert.equal(count, 120);
  console.log(
    dialect,
    version,
    count,
    "order permutations with widen and retained index passed",
  );
} finally {
  await db.close();
}
