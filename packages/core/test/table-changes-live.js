import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { parse, buildSchema, generate, validateSchema } from "../dist/index.js";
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
// Exercise table-level ALTER replay against the actual storage catalogs.
const changes = pg
  ? `
CREATE TABLE links_parent(id INT, tags INT[], value VARCHAR(10) NOT NULL) PARTITION BY RANGE(id);
CREATE TABLE links_child(value VARCHAR(10) NOT NULL, tags INT[][], id INT);
ALTER TABLE links_parent ATTACH PARTITION links_child DEFAULT;
ALTER TABLE links_parent DETACH PARTITION links_child;
ALTER TABLE links_parent ATTACH PARTITION links_child FOR VALUES FROM (1) TO (10);`
  : `
CREATE TABLE option_change(id INT, msg VARCHAR(10)) ENGINE=InnoDB;
ALTER TABLE option_change DEFAULT CHARACTER SET utf8mb4, COLLATE=utf8mb4_bin, MODIFY COLUMN msg TEXT;
ALTER TABLE option_change PARTITION BY HASH(id) PARTITIONS 2;
CREATE TABLE geo_change(location POINT NOT NULL);
CREATE SPATIAL INDEX geo_change_idx ON geo_change(location);`;
const emitted = generate(parse(changes, target), target);
run(emitted);
if (pg) {
  assert.equal(
    run(
      "INSERT INTO links_parent VALUES (2,ARRAY[1],'x') RETURNING tableoid::regclass",
    ),
    "links_child",
  );
  for (const [i, cols] of [
    "id INT, tags INT[], value VARCHAR(8) NOT NULL",
    "id INT, tags INT, value VARCHAR(10) NOT NULL",
    "id INT, tags INT[], value VARCHAR(10)",
  ].entries()) {
    const bad =
      "CREATE TABLE mismatch" +
      i +
      "(" +
      cols +
      ");ALTER TABLE links_parent ATTACH PARTITION mismatch" +
      i +
      " DEFAULT;";
    assert.throws(
      () => run(bad),
      (e) => /ERROR/.test(e.stderr),
    );
    assert.throws(
      () => buildSchema(emitted + bad, target),
      /partition columns/,
    );
  }
} else {
  assert.equal(
    run(
      "SELECT COUNT(*) FROM information_schema.partitions WHERE table_schema=DATABASE() AND table_name='option_change'",
    ),
    "2",
  );
  assert.equal(
    run(
      "SELECT collation_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='option_change' AND column_name='msg'",
    ),
    "utf8mb4_bin",
  );
  assert.equal(
    run(
      "SELECT index_type FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='geo_change'",
    ),
    "SPATIAL",
  );
  for (const [i, [columns, keys]] of [
    ["v POINT", "v"],
    ["v INT NOT NULL", "v"],
    ["v POINT NOT NULL, w POINT NOT NULL", "v,w"],
    ["v POINT NOT NULL", "v(4)"],
  ].entries()) {
    const invalid =
      "CREATE TABLE bad_geo" +
      i +
      "(" +
      columns +
      "); CREATE SPATIAL INDEX invalid_idx ON bad_geo" +
      i +
      "(" +
      keys +
      ");";
    assert.throws(
      () => run(invalid),
      (e) => /ERROR/.test(e.stderr),
    );
    assert.equal(validateSchema(invalid, target).valid, false);
  }
  run(
    generate(
      parse("ALTER TABLE option_change REMOVE PARTITIONING", target),
      target,
    ),
  );
  assert.equal(
    run(
      "SELECT COUNT(partition_name) FROM information_schema.partitions WHERE table_schema=DATABASE() AND table_name='option_change'",
    ),
    "0",
  );
}
console.log(
  image,
  "table-option and partition migration catalog checks passed",
);

// Send concurrent PostgreSQL statements separately, outside a transaction.
const controls = pg
  ? "CREATE INDEX CONCURRENTLY IF NOT EXISTS control_ix ON ddl_controls(v); DROP INDEX CONCURRENTLY IF EXISTS control_ix;"
  : "CREATE INDEX control_ix ON ddl_controls(v) ALGORITHM=INPLACE LOCK=NONE; DROP INDEX control_ix ON ddl_controls ALGORITHM=INPLACE LOCK=NONE; ALTER TABLE ddl_controls ADD COLUMN flag INT, ALGORITHM=INSTANT, LOCK=DEFAULT; ALTER TABLE ddl_controls DROP COLUMN flag, ALGORITHM=COPY, LOCK=SHARED;";
const original = "CREATE TABLE ddl_controls(id INT PRIMARY KEY,v INT);";
run(original + "INSERT INTO ddl_controls VALUES(1,42);");
for (const statement of parse(controls, target)) {
  const ddl = generate([statement], target);
  run(ddl);
  if (statement.kind === "CreateIndex" || statement.kind === "DropIndex") {
    const count = run(
      pg
        ? "SELECT COUNT(*) FROM pg_indexes WHERE tablename='ddl_controls' AND indexname='control_ix'"
        : "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='ddl_controls' AND index_name='control_ix'",
    );
    assert.equal(count, statement.kind === "CreateIndex" ? "1" : "0");
  }
}
assert.equal(run("SELECT v FROM ddl_controls WHERE id=1"), "42");
assert.equal(buildSchema(original + controls, target).indexes.length, 0);
console.log(image, "online DDL options and retained rows passed");
