import assert from "node:assert/strict";
import { diffSchemas, planPreflight } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "mysql");
const target = { dialect, version };
const db = connectSession(id, false, "ddl_test");
const options = {
  reviewOnly: true,
  ignoreColumnOrder: true,
  mysqlAlterIndexes: true,
};
const gen =
  "doc JSON, v VARCHAR(36) GENERATED ALWAYS AS (json_unquote(json_extract(doc, '$._id'))) STORED, KEY ix(v)";
const bin = "utf8mb4 COLLATE=utf8mb4_bin";
const compressed = bin + " ROW_FORMAT=COMPRESSED";
const cases = [
  [
    "i int,v varchar(36),primary key(i,v)",
    "i int,v varchar(36),primary key(i,v(10))",
  ],
  ["i int,key ix(i) invisible", "i int,key ix(i)"],
  ["i int,key ix(i)", "i int,key ix(i) invisible"],
  ["v varchar(100)", "v varchar(50)"],
  [
    "v varchar(30)",
    "v varchar(30)",
    "utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
    "utf8mb3 ROW_FORMAT=COMPRESSED",
  ],
  ["i int", "i int", compressed, bin],
  [gen, gen, "utf8mb3 ROW_FORMAT=COMPRESSED", bin],
  [gen, gen, compressed, "utf8mb3"],
  [
    "i int," + gen.replace("36", "50"),
    "i int," + gen,
    bin,
    bin,
    "PARTITION BY HASH(i) PARTITIONS 2",
  ],
  ["i int, v varchar(20)", "v varchar(30), i int"],
  ["i int, v varchar(20)", "i int, v varchar(20),KEY vi(v)"],
];
async function show(name) {
  const [row] = await db.query("SHOW CREATE TABLE " + name);
  return row["Create Table"].replace("`review_dst`", "`review_src`") + ";";
}
const cleanup = "DROP TABLE IF EXISTS review_src, review_dst";
try {
  for (const [a, b, c = bin, d = c, p = ""] of cases) {
    const create = (name, cols, charset) =>
      "CREATE TABLE " +
      name +
      "(" +
      cols +
      ") ENGINE=InnoDB DEFAULT CHARSET=" +
      charset +
      " " +
      p;
    await db.execute(cleanup);
    await db.execute(create("review_src", a, c));
    await db.execute(create("review_dst", b, d));
    const source = await show("review_src"),
      desired = await show("review_dst");
    const generated = a.includes("doc JSON");
    if (generated)
      await db.execute(
        "INSERT INTO review_src(doc) VALUES(JSON_OBJECT('_id','sample'))",
      );
    if (a.includes("primary key")) {
      await db.execute(
        "INSERT INTO review_src VALUES (1,'abcdefghij1'),(1,'abcdefghij2')",
      );
      const check = planPreflight(source, desired, target).checks.find(
        (c) => c.kind === "duplicate-key",
      );
      assert.equal((await db.query(check.sql))[0].incompatible_rows, "2");
      await db.execute("DELETE FROM review_src WHERE v='abcdefghij2'");
    }
    const result = diffSchemas(source, desired, target, options);
    assert.ok(result.sql);
    await db.execute(result.sql);
    if (generated)
      assert.equal((await db.query("SELECT v FROM review_src"))[0].v, "sample");
    const actual = await show("review_src");
    assert.equal(
      diffSchemas(actual, desired, target, options).sql,
      "",
      actual + " vs " + desired,
    );
    const metadata = (name) =>
      db.query(
        "SELECT column_name,column_type,character_set_name,collation_name FROM information_schema.columns WHERE table_schema=database() AND table_name='" +
          name +
          "' ORDER BY column_name",
      );
    assert.deepEqual(
      await metadata("review_src"),
      await metadata("review_dst"),
    );
  }
  console.log(
    version,
    cases.length,
    "MySQL migrations matched column metadata and converged after replay",
  );
} finally {
  try {
    await db.execute(cleanup);
  } finally {
    await db.close();
  }
}
