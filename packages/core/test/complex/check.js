import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parse,
  generate,
  buildSchema,
  SqlSyntaxError,
} from "../../dist/index.js";
import { download } from "../real/fetch.js";
const [id, image, cache] = process.argv.slice(2),
  [db, version] = image.split(":"),
  pg = db === "postgres";
const dialect = pg ? "postgresql" : "mysql",
  target = { dialect, version };
const fixture = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const emit = (sql) => generate(parse(sql, target), target);
function run(sql, ns) {
  const client = pg
    ? ["psql", "-XqAt", "-F", "\t", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
    : [
        "mysql",
        "-uroot",
        "-NBr",
        "--default-character-set=utf8mb4",
        "ddl_test",
      ];
  const setup = ns
    ? pg
      ? "SET search_path TO " + ns + ",public;"
      : "USE " + ns + ";"
    : "";
  return execFileSync("docker", ["exec", "-i", id, ...client], {
    input: (pg ? "SET client_min_messages=error; " : "") + setup + "\n" + sql,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trimEnd();
}
function create(ns) {
  run((pg ? "CREATE SCHEMA " : "CREATE DATABASE ") + ns + ";");
}
const digest = (x) => createHash("sha256").update(x).digest("hex");
const pathSql = fixture("path-" + dialect + ".sql");
const nested = fixture("nested-" + dialect + ".sql");
if (pg)
  run(
    "CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS btree_gin;",
  );
function pathCheck(ns, sql) {
  create(ns);
  run(sql, ns);
  const model = buildSchema(sql, target);
  assert.deepEqual(
    model.indexes.map((i) => i.name),
    [["idx_edition_code"]],
  );
  const value = "Paperback",
    hash = digest(value.toLowerCase());
  run(
    `INSERT INTO editions(attributes) VALUES ('{"format":"${value}"}'),('{"format":"paperback"}'),('{"missing":true}');`,
    ns,
  );
  assert.equal(
    run(
      "SELECT coalesce(edition_code,'missing') FROM editions ORDER BY id;",
      ns,
    ),
    [hash, hash, "missing"].join("\n"),
  );
  const explain = pg
    ? "SET enable_seqscan=off; EXPLAIN SELECT id FROM editions WHERE"
    : "EXPLAIN SELECT id FROM editions FORCE INDEX (idx_edition_code) WHERE";
  assert.match(
    run(explain + " edition_code='" + hash + "';", ns),
    /idx_edition_code/,
  );
  const first = run("SELECT min(id) FROM editions;", ns);
  assert.equal(first, model.tables[0].options.AUTO_INCREMENT ?? "1");
  run(
    `UPDATE editions SET attributes='{"format":"Other"}' WHERE id=${first};`,
    ns,
  );
  assert.equal(
    run("SELECT edition_code FROM editions WHERE id=" + first + ";", ns),
    digest("other"),
  );
}
function nestedCheck(ns, sql) {
  create(ns);
  run(sql, ns);
  const record = {
    profile: {
      items: [
        { sku: "O'Reilly, (x);", qty: 2 },
        { sku: "B", qty: 1 },
      ],
    },
  };
  run(
    "INSERT INTO editions(id) VALUES (1); INSERT INTO editions(id,payload) VALUES (2,'" +
      JSON.stringify(record).replaceAll("'", "''") +
      "');",
    ns,
  );
  for (const bad of [
    {},
    { profile: { items: [] } },
    {
      profile: {
        items: [
          { sku: "x", qty: 1 },
          { sku: "z", qty: 0 },
        ],
      },
    },
  ]) {
    assert.throws(
      () =>
        run(
          "INSERT INTO editions(id,payload) VALUES (3,'" +
            JSON.stringify(bad) +
            "');",
          ns,
        ),
      (e) => /valid_doc/i.test(String(e.stderr)),
    );
  }
  const data = run(
    "SELECT first_sku," +
      (pg ? "encode(fingerprint,'hex')" : "lower(hex(fingerprint))") +
      " FROM editions ORDER BY id;",
    ns,
  );
  assert.deepEqual(
    data.split("\n").map((row) => row.split("\t")[0]),
    ["sample", record.profile.items[0].sku],
  );
  return data;
}
pathCheck("hash_src", pathSql);
pathCheck("hash_out", emit(pathSql));
const expected = nestedCheck("json_src", nested);
assert.equal(nestedCheck("json_out", emit(nested)), expected);
if (!pg) {
  const deep = fixture("deep-mysql.sql");
  function deepCheck(ns, sql) {
    run(sql, ns);
    const row = run(
      `INSERT INTO edition_labels VALUES (1,'{"printing":{"qty":4,"labels":[{"name":"A/B"},{"name":"ignored"}]}}',DEFAULT,DEFAULT); SELECT label_code,qty FROM edition_labels;`,
      ns,
    );
    assert.equal(row, digest("a/b") + "\t4");
  }
  deepCheck("json_src", deep);
  deepCheck("json_out", emit(deep));
  const deepDump = emit(
    run("SHOW CREATE TABLE edition_labels;", "json_src")
      .split("\t")
      .slice(1)
      .join("\t"),
  );
  const show = (ns) =>
    run("SHOW CREATE TABLE editions;", ns).split("\t").slice(1).join("\t");
  pathCheck("hash_dump", emit(show("hash_src")));
  assert.equal(nestedCheck("json_dump", emit(show("json_src"))), expected);
  deepCheck("json_dump", deepDump);
}
console.log(image, "edition code SHA-256 and nested JSON behavior matched");
const temporal =
  "https://raw.githubusercontent.com/temporalio/temporal/6ceffa187201bf8deb31bd19c4d3ab9ac6b40425/schema/" +
  (pg ? "postgresql/v12" : "mysql/v8") +
  "/visibility/versioned/";
const vectors =
  "https://raw.githubusercontent.com/pgvector/pgvector/5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc/test/sql/";
const files = Object.entries(JSON.parse(fixture(dialect + ".json"))).map(
  ([file, hash]) => {
    const migration = file.startsWith(dialect + "-");
    const url = migration
      ? temporal + file.slice(dialect.length + 1).replace("-", "/")
      : vectors + file;
    return { file, migration, sql: download(url, join(cache, file), hash) };
  },
);
const original = files
  .filter((f) => f.migration)
  .map((f) => f.sql)
  .join("\n");
// Run Temporal's procedural bootstrap verbatim on both servers. Only table and index DDL enters the parser.
const setup = pg ? original.match(/DO LANGUAGE[\s\S]*?ON NULL INPUT;/)[0] : "";
const ddl = original.replace(setup, "");
const model = buildSchema(ddl, target);
function temporalCheck(ns, script) {
  create(ns);
  run(script, ns);
  const cols = run(
    pg
      ? `SELECT table_name,column_name,data_type,is_nullable,coalesce(generation_expression,'') FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY table_name,ordinal_position;`
      : `SELECT table_name,column_name,column_type,is_nullable,generation_expression FROM information_schema.columns WHERE table_schema=database() ORDER BY table_name,ordinal_position;`,
    ns,
  );
  const indexes = run(
    pg
      ? `SELECT indexname,replace(indexdef,' ON '||current_schema()||'.',' ON ') FROM pg_indexes WHERE schemaname=current_schema() AND indexname NOT LIKE '%_pkey' ORDER BY indexname;`
      : `SELECT index_name,table_name,index_type,seq_in_index,coalesce(column_name,expression),collation FROM information_schema.statistics WHERE table_schema=database() AND index_name!='PRIMARY' ORDER BY index_name,seq_in_index;`,
    ns,
  );
  const names = new Set(indexes.split("\n").map((r) => r.split("\t")[0]));
  assert.deepEqual(
    [...names].sort(),
    model.indexes.map((i) => i.name[0]).sort(),
  );
  assert.deepEqual(
    cols
      .split("\n")
      .map((row) => row.split("\t").slice(0, 2).join("."))
      .sort(),
    model.tables
      .flatMap((t) => t.columns.map((c) => t.name[0] + "." + c.name))
      .sort(),
  );
  const result = run(
    `INSERT INTO executions_visibility(namespace_id,run_id,start_time,execution_time,workflow_id,workflow_type_name,status,encoding,search_attributes) VALUES ('n','r','2026-01-01','2026-01-01','w','task',1,'json','{"BatcherUser":"Alice","BuildIds":["one","two"],"TemporalSchedulePaused":true}');
 SELECT BatcherUser,TemporalSchedulePaused,BuildIds FROM executions_visibility;`,
    ns,
  );
  assert.match(result, /Alice.*one.*two/);
  return { cols, indexes, result };
}
const upstream = temporalCheck("temporal_src", original);
assert.deepEqual(
  temporalCheck("temporal_out", setup + "\n" + emit(ddl)),
  upstream,
);
console.log(
  image,
  "Temporal",
  parse(ddl, target).length,
  "statements",
  model.indexes.length,
  "indexes matched",
);
if (pg) {
  console.log(
    image,
    "pgvector",
    run("SELECT extversion FROM pg_extension WHERE extname='vector';"),
  );
  for (const f of files.filter((f) => !f.migration)) {
    // First L2 example from each upstream regression script, including its original inserts.
    const lines = f.sql.split("\n");
    const table = lines.find((s) => s.startsWith("CREATE TABLE"));
    const index = lines.find((s) => s.startsWith("CREATE INDEX"));
    const inserts = lines
      .filter((s) => s.startsWith("INSERT INTO"))
      .slice(0, 2);
    const query = lines.find((s) => s.startsWith("SELECT * FROM t ORDER BY"));
    function probe(ns, replay) {
      create(ns);
      const statement = (sql) => (replay ? emit(sql) : sql);
      const output = run(
        [
          statement(table),
          inserts[0],
          statement(index),
          inserts[1],
          "SET enable_seqscan=off;",
          query,
          "SELECT replace(indexdef,' ON '||current_schema()||'.',' ON ') FROM pg_indexes WHERE schemaname=current_schema();",
        ].join("\n"),
        ns,
      );
      assert.match(output, /t_val_idx/);
      return output;
    }
    assert.deepEqual(
      probe("out_" + f.file.split(".")[0], true),
      probe("src_" + f.file.split(".")[0], false),
    );
  }
  console.log(image, "pgvector HNSW/IVFFlat indexes and L2 ordering matched");
}
