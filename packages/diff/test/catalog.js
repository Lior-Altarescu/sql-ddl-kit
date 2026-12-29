import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { compareSchemas, previewDDL, planMigration } from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const pg = dialect === "postgresql";
const query = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-NBr", "-uroot", "ddl_test"]),
    ],
    { input, encoding: "utf8" },
  ).trim();
const scope = pg ? "table_schema='public'" : "table_schema=database()";
const metadata = `SELECT ordinal_position,column_name,${pg ? "data_type" : "column_type"},is_nullable,character_maximum_length,numeric_precision,numeric_scale,column_default,collation_name,generation_expression FROM information_schema.columns WHERE ${scope} AND table_name='sample' ORDER BY ordinal_position;`;
const catalog =
  metadata +
  (pg
    ? `
 SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='sample'::regclass ORDER BY 1;
 SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='sample' ORDER BY 1;`
    : `
 SELECT constraint_type,constraint_name FROM information_schema.table_constraints WHERE ${scope} AND table_name='sample' ORDER BY 1,2;
 SELECT index_name,seq_in_index,column_name,collation,non_unique,index_type FROM information_schema.statistics WHERE ${scope} AND table_name='sample' ORDER BY 1,2;
 SELECT check_clause FROM information_schema.check_constraints WHERE constraint_schema=database() AND constraint_name='positive';`);
const reset = "DROP TABLE IF EXISTS sample; ";
const schema = (cols, extra = "") =>
  "CREATE TABLE sample(" + cols + ");" + extra;
const base = "id INT PRIMARY KEY, amount DECIMAL(9,2)";
const pairs = [
  [schema(base), schema(base.replace("INT", "INTEGER")), false],
  [schema(base), schema(base.replace("9,2", "9,3")), true],
  [schema(base), schema(base + " NOT NULL"), true],
  [schema(base), schema(base + " DEFAULT 0"), true],
  [
    schema(base + ", CONSTRAINT positive CHECK(amount>0)"),
    schema(base + ", CONSTRAINT positive CHECK(amount>1)"),
    true,
  ],
  [schema(base + ", CONSTRAINT uq UNIQUE(amount)"), schema(base), true],
  [
    schema(base, "CREATE INDEX ix ON sample(amount,id);"),
    schema(base, "CREATE INDEX ix ON sample(id,amount);"),
    true,
  ],
  [
    schema(base, "CREATE INDEX ix ON sample(amount);"),
    schema(base, "CREATE INDEX ix ON sample(amount DESC);"),
    true,
  ],
  [
    schema(
      base + ", total DECIMAL(12,2) GENERATED ALWAYS AS (amount*2) STORED",
    ),
    schema(
      base + ", total DECIMAL(12,2) GENERATED ALWAYS AS (amount*3) STORED",
    ),
    true,
  ],
  [schema(base), schema("amount DECIMAL(9,2), id INT PRIMARY KEY"), true],
  [schema("x VARCHAR(20)"), schema("x VARCHAR(10)"), true],
  [schema("x INT"), schema("x INT NULL"), false],
];
if (pg)
  pairs.push([
    schema(base, "CREATE INDEX ix ON sample(amount) WHERE amount>0;"),
    schema(base, "CREATE INDEX ix ON sample(amount) WHERE amount>10;"),
    true,
  ]);
else
  pairs.push(
    [schema("x INT"), schema("x INT UNSIGNED"), true],
    [
      schema("x VARCHAR(10) COLLATE utf8mb4_bin"),
      schema("x VARCHAR(10) COLLATE utf8mb4_0900_ai_ci"),
      true,
    ],
  );
for (const [a, b, different] of pairs) {
  const read = (sql) => query(reset + sql + catalog);
  const ca = read(a),
    cb = read(b);
  assert.ok(ca && cb);
  assert.equal(ca !== cb, different, "server: " + a + " / " + b);
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    assert.equal(
      compareSchemas(from, to, target).length > 0,
      different,
      "diff: " + from + " / " + to,
    );
    assert.deepEqual(compareSchemas(from, from, target), []);
  }
}
const a = schema(
  "id INT PRIMARY KEY, title VARCHAR(40)",
  "CREATE INDEX by_title ON sample(title);",
);
const b = a
  .replace("title VARCHAR", "label VARCHAR")
  .replace("(title)", "(label)");
const renames = [
  { object: "column", table: ["sample"], from: "title", to: "label" },
];
assert.match(previewDDL(a, b, target), /DROP COLUMN/);
const sql = previewDDL(a, b, target, { renames });
assert.doesNotMatch(sql, /DROP/i);
const observed = query(
  reset + a + "INSERT INTO sample VALUES(1,'retained');" + sql + catalog,
);
assert.equal(query("SELECT label FROM sample WHERE id=1;"), "retained");
assert.equal(observed, query(reset + b + catalog));
assert.equal(previewDDL(a + sql, b, target), "");
assert.ok(planMigration(a, a.replace("40", "5"), target).changes.length);
console.log(
  dialect,
  version,
  pairs.length,
  "catalog pairs in both directions, indexed rename and data preservation passed",
);

const vector = process.argv[5] === "vector";
const fixtures = pg
  ? [
      ["body JSONB", "INDEX ix ON sample USING gin(body jsonb_path_ops)"],
      ["region int4range", "INDEX ix ON sample USING gist(region)"],
      ["created_at TIMESTAMP", "INDEX ix ON sample USING brin(created_at)"],
      ["price INT", "INDEX ix ON sample(price) WHERE price > 0"],
    ]
  : [
      ["body TEXT", "FULLTEXT INDEX ix ON sample(body)"],
      ["location POINT NOT NULL", "SPATIAL INDEX ix ON sample(location)"],
    ];
if (vector) {
  query("CREATE EXTENSION vector;");
  target.extensions = ["vector"];
  fixtures.push([
    "embedding vector(3)",
    "INDEX ix ON sample USING hnsw(embedding vector_cosine_ops) WITH(m=16)",
  ]);
}
for (const [column, index] of fixtures) {
  const before = schema(column);
  const desired = before + "CREATE " + index + ";";
  const plan = previewDDL(before, desired, target);
  assert.match(plan, /INDEX/);
  const actual = query(reset + before + plan + catalog);
  assert.equal(actual, query(reset + desired + catalog));
  assert.equal(previewDDL(before + plan, desired, target), "");
}
console.log(
  dialect,
  version,
  fixtures.length,
  "index previews matched independent catalogs",
  vector ? "including pgvector" : "",
);
const unordered =
  "CREATE TABLE child(parent_id INT, CONSTRAINT fk FOREIGN KEY(parent_id) REFERENCES parent(id));CREATE TABLE parent(id INT PRIMARY KEY);";
const ordered = previewDDL("", unordered, target);
assert.ok(ordered.indexOf("parent") < ordered.indexOf("child"));
query(ordered + "INSERT INTO parent VALUES(7);INSERT INTO child VALUES(7);");
assert.equal(
  query("SELECT count(*) FROM parent JOIN child ON parent.id=child.parent_id;"),
  "1",
);
const cleanup = previewDDL(unordered, "", target);
assert.match(cleanup, /DROP TABLE .child.;\nDROP TABLE .parent.;/);
query(cleanup);
console.log(dialect, version, "foreign key creation and removal order passed");
const editions = pg
  ? "CREATE TABLE editions(id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,attributes JSONB NOT NULL, edition_code TEXT GENERATED ALWAYS AS (md5(lower(attributes ->> 'format'))) STORED); CREATE INDEX idx_edition_code ON editions(edition_code);"
  : "CREATE TABLE editions(id INT AUTO_INCREMENT PRIMARY KEY,attributes JSON NOT NULL, edition_code CHAR(64) GENERATED ALWAYS AS (SHA2(LOWER(attributes ->> '$.format'), 256)) VIRTUAL, INDEX idx_edition_code(edition_code));";
const ddl = previewDDL("", editions, target);
query(ddl + `INSERT INTO editions(attributes) VALUES ('{"format":"Paperback"}');`);
const hash = query("SELECT edition_code FROM editions;");
assert.equal(
  hash,
  createHash(pg ? "md5" : "sha256")
    .update("paperback")
    .digest("hex"),
);
assert.equal(previewDDL(ddl, editions, target), "");
assert.equal(
  planMigration(editions, editions.replace("format'", "binding'"), target)
    .changes.length > 0,
  true,
);
console.log(
  dialect,
  version,
  "generated JSON index, hash and path change passed",
);
