import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { casesFor } from "./types.js";
import { parse, SqlSyntaxError } from "../dist/index.js";
const [id, image] = process.argv.slice(2);
const [db, version] = image.split(":"),
  pg = db === "postgres";
const target = { dialect: pg ? "postgresql" : "mysql", version };
const { valid, invalid } = casesFor(target);
function run(input) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-uroot", "-NB", "ddl_test"]),
    ],
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}
const table = (i, type) => "CREATE TABLE dtype_" + i + " (v " + type + ");";
const query = pg
  ? "SELECT c.relname,format_type(a.atttypid,a.atttypmod) FROM pg_attribute a JOIN pg_class c ON a.attrelid=c.oid WHERE c.relname LIKE 'dtype_%' AND a.attname='v'"
  : "SELECT table_name,column_type FROM information_schema.columns WHERE table_schema=database() AND table_name LIKE 'dtype_%'";
const ddl = valid.map((type, i) => {
  const sql = table(i, type);
  const node = parse(sql, target)[0].columns[0].dataType;
  assert.equal(sql.slice(node.start.offset, node.end.offset), type);
  return sql;
});
const rows = run(ddl.join("\n") + "\n" + query + ";").split("\n");
const catalog = new Map(rows.map((row) => row.split(pg ? "|" : "\t")));
for (const [i, type] of valid.entries()) {
  const actual = catalog.get("dtype_" + i);
  assert.ok(actual, type);
  const expected = (
    pg
      ? {
          "TIME(7) WITH TIME ZONE": "time(6) with time zone",
          "INT[][]": "integer[]",
          "FLOAT(42)": "double precision",
          "INTERVAL DAY TO SECOND(3)": "interval day to second(3)",
        }
      : {
          "INT UNSIGNED": "int unsigned",
          "VECTOR(32)": "vector(32)",
          "DOUBLE PRECISION": "double",
          BOOLEAN: "tinyint(1)",
        }
  )[type];
  if (expected) assert.equal(actual, expected, type);
}
for (const type of invalid) {
  const sql = table("bad", type);
  assert.throws(() => parse(sql, target), SqlSyntaxError, type);
  assert.throws(
    () => run(sql),
    (e) => /ERROR[: ]/.test(String(e.stderr)),
    type,
  );
}
run(valid.map((_, i) => "DROP TABLE dtype_" + i + ";").join("\n"));
console.log(image, valid.length, "accepted", invalid.length, "rejected");
