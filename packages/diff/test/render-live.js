import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { previewDDL } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql",
  target = { dialect, version };
const run = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : [
            "mysql",
            "--default-character-set=utf8mb4",
            "-NBr",
            "-uroot",
            "ddl_test",
          ]),
    ],
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
const render = (a, b) => previewDDL(a, b, target, { transaction: true });
// Equivalent DEFAULT / NOT NULL ordering must not trigger a table rewrite.
const originalDefault =
  "CREATE TABLE default_order(id INT DEFAULT 7 NOT NULL);";
const canonicalDefault = originalDefault.replace(
  "DEFAULT 7 NOT NULL",
  "NOT NULL DEFAULT 7",
);
assert.equal(previewDDL(originalDefault, canonicalDefault, target), "");
run(
  originalDefault +
    canonicalDefault.replace("default_order", "default_canonical"),
);
const defaultMetadata = (table) =>
  run(
    "SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema=" +
      (pg ? "current_schema()" : "database()") +
      " AND table_name='" +
      table +
      "' AND column_name='id';",
  );
assert.ok(defaultMetadata("default_order"));
assert.equal(
  defaultMetadata("default_order"),
  defaultMetadata("default_canonical"),
);
if (pg) {
  const identity =
    "CREATE TABLE identity_probe(id bigint GENERATED ALWAYS AS IDENTITY (CACHE 1 START WITH 3 INCREMENT BY 2));";
  const reordered = identity.replace(
    "CACHE 1 START WITH 3 INCREMENT BY 2",
    "INCREMENT 2 START 3 CACHE 1",
  );
  assert.equal(render(identity, reordered), "");
  const insert = "INSERT INTO identity_probe DEFAULT VALUES RETURNING id;";
  assert.equal(run(identity + insert), "3");
  const changed = reordered.replace("CACHE 1", "CACHE 7");
  run(render(identity, changed));
  assert.equal(
    run(
      "SELECT seqcache FROM pg_sequence WHERE seqrelid='identity_probe_id_seq'::regclass;",
    ),
    "7",
  );
  assert.equal(run(insert), "5");
  run(render(changed, identity));
  assert.equal(
    run(
      "SELECT seqcache FROM pg_sequence WHERE seqrelid='identity_probe_id_seq'::regclass;",
    ),
    "1",
  );

  const src =
    "CREATE TABLE bound_ranges(k INT) PARTITION BY RANGE(k);CREATE TABLE early_ranges PARTITION OF bound_ranges FOR VALUES FROM (1) TO (10);CREATE TABLE late_ranges PARTITION OF bound_ranges FOR VALUES FROM (10) TO (20);";
  const dst = src.replaceAll("(10)", "(14)");
  run(src + "INSERT INTO bound_ranges VALUES (3),(17);");
  run("BEGIN;" + render(src, dst) + "COMMIT;");
  run("INSERT INTO bound_ranges VALUES (11);");
  assert.equal(
    run("SELECT tableoid::regclass FROM bound_ranges WHERE k=11;"),
    "early_ranges",
  );
  assert.throws(
    () => run("BEGIN;" + render(dst, src) + "COMMIT;"),
    /partition constraint/,
  );
  assert.equal(
    run("SELECT string_agg(k::text,',' ORDER BY k) FROM bound_ranges;"),
    "3,11,17",
  );
  assert.equal(
    run(
      "SELECT count(*) FROM pg_inherits WHERE inhparent='bound_ranges'::regclass;",
    ),
    "2",
  );
} else {
  const risk = "CREATE TABLE visible_only(x INT, h INT INVISIBLE);";
  run(risk + "INSERT INTO visible_only(x,h) VALUES(17,5);");
  assert.throws(
    () => run("ALTER TABLE visible_only DROP COLUMN x;"),
    /visible column/i,
  );
  assert.throws(
    () =>
      render(
        risk,
        risk.replace("x INT, h INT INVISIBLE", "h INT INVISIBLE, y INT"),
      ),
    /last visible/,
  );
  assert.throws(
    () => render(risk, risk.replace("x INT", "X INT")),
    /case of a MySQL column/,
  );
  assert.equal(run("SELECT X, h FROM visible_only;"), "17\t5");
  const src =
    "CREATE TABLE markers(id INT PRIMARY KEY,name VARCHAR(60) NOT NULL UNIQUE,msg TEXT) CHARSET=latin1 COLLATE=latin1_bin;";
  const dst = src.replaceAll("latin1", "utf8mb4");
  run(
    src +
      "INSERT INTO markers VALUES (1,'Málaga','café'), (2,'malaga','text');" +
      render(src, dst),
  );
  assert.equal(
    run("SELECT CONCAT(name,' ',msg) FROM markers WHERE id=1;"),
    "Málaga café",
  );
  run("INSERT INTO markers VALUES(3,'😄','🌊');");
  assert.equal(run("SELECT msg FROM markers WHERE id=3;"), "🌊");
  assert.throws(
    () => run(render(dst, dst.replace("utf8mb4_bin", "utf8mb4_0900_ai_ci"))),
    /Duplicate entry/,
  );
  assert.equal(run("SELECT count(*) FROM markers;"), "3");
  const narrow =
    "CREATE TABLE tiny_labels(v TINYTEXT) CHARSET=latin1 COLLATE=latin1_bin;";
  run(narrow + "INSERT INTO tiny_labels VALUES(REPEAT('é',200));");
  assert.throws(
    () => run(render(narrow, narrow.replaceAll("latin1", "utf8mb4"))),
    /Data too long/,
  );
  assert.equal(run("SELECT OCTET_LENGTH(v) FROM tiny_labels;"), "200");
  const catalog = (name) =>
    run(
      "SELECT column_type,collation_name,is_nullable,column_key FROM information_schema.columns WHERE table_schema=database() AND table_name='" +
        name +
        "' ORDER BY ordinal_position;",
    );
  run(dst.replace("markers", "markers_expected"));
  assert.equal(catalog("markers"), catalog("markers_expected"));
}
console.log(
  dialect,
  version,
  pg
    ? "partition rebind and rollback"
    : "encoding conversion, index conflict and row preservation",
  "passed",
);
