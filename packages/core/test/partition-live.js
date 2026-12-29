import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  parse,
  generate,
  validateSchema,
  SqlSyntaxError,
} from "../dist/index.js";
import {
  mysqlPartitions,
  postgresPartitions,
  rejectedPartitions,
} from "./partitions.js";
const [id, image] = process.argv.slice(2),
  [db, version] = image.split(":"),
  pg = db === "postgres";
const target = { dialect: pg ? "postgresql" : "mysql", version };
function run(input) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-U", "postgres", "-XqAt", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-uroot", "-NBr", "ddl_test"]),
    ],
    { input, encoding: "utf8", stdio: "pipe" },
  ).trim();
}
const sql = pg ? postgresPartitions : mysqlPartitions;
const report = validateSchema(sql, target);
assert.equal(report.valid, true, JSON.stringify(report.diagnostics));
const regenerated = generate(parse(sql, target), target);
const insert = "INSERT INTO ranges_a VALUES (1,4),(100,2),(150,3);";
const check = pg
  ? `
INSERT INTO markers VALUES('A'),('C'),(NULL);
INSERT INTO windows_test VALUES ('2026-01-01',0);
SELECT tableoid::regclass,count(*) FROM ranges_a GROUP BY 1 ORDER BY 1;
SELECT tableoid::regclass,count(*) FROM markers GROUP BY 1 ORDER BY 1;
SELECT tableoid::regclass FROM windows_test;
SELECT relname,pg_get_partkeydef(oid),pg_get_expr(relpartbound,oid)
FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind IN ('r','p') ORDER BY relname;`
  : `
INSERT INTO markers VALUES ('a',1),('c',3);
INSERT INTO windows_test VALUES ('2026-01-01');
INSERT INTO range_test VALUES ('2026-01-01');
SELECT count(*) FROM ranges_a PARTITION (low);
SELECT count(*) FROM ranges_a PARTITION (high);
SELECT count(*) FROM markers PARTITION (p2);
SELECT count(*) FROM windows_test PARTITION (p1);
SELECT count(*) FROM range_test PARTITION (p1);
SELECT table_name,partition_name,subpartition_name,partition_method,subpartition_method,partition_description
FROM information_schema.partitions WHERE table_schema=database() ORDER BY table_name,partition_ordinal_position,subpartition_ordinal_position;`;
function replay(name, ddl) {
  const setup = pg
    ? "CREATE SCHEMA " + name + "; SET search_path TO " + name + ";"
    : "CREATE DATABASE " + name + ";USE " + name + ";";
  return run(setup + ddl + insert + check);
}
const result = replay("part_source", sql);
assert.equal(replay("part_output", regenerated), result);
if (!pg) {
  const dump = parse(sql, target)
    .map(
      (t) =>
        run("SHOW CREATE TABLE part_source." + t.name[0] + ";").split("\t")[1] +
        ";",
    )
    .join("\n");
  assert.equal(
    replay("part_dump", generate(parse(dump, target), target)),
    result,
  );
}
if (pg) {
  assert.match(result, /low[01]\|1/);
  assert.match(result, /high\|2/);
  assert.match(result, /markers_a\|2/);
  assert.match(result, /markers_other\|1/);
  assert.match(result, /recent\n/);
} else
  assert.deepEqual(result.split("\n").slice(0, 5), ["1", "2", "1", "1", "1"]);
for (const statement of rejectedPartitions[target.dialect]) {
  assert.throws(
    () =>
      run(
        (pg ? "SET search_path TO part_source;" : "USE part_source;") +
          statement +
          ";",
      ),
    (error) => error.stderr.includes("ERROR"),
    statement,
  );
  try {
    assert.equal(
      validateSchema(sql + statement, target).valid,
      false,
      statement,
    );
  } catch (error) {
    if (!(error instanceof SqlSyntaxError)) throw error;
  }
}
console.log(
  image,
  "partition routing, catalog replay and",
  rejectedPartitions[target.dialect].length,
  "negative declarations matched",
);
