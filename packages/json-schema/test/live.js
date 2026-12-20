// Run with node test/live.js [postgres:18 ...]. Each server has its own isolated container.
import { liveJson } from "./json-cases.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import formats from "ajv-formats";
import { extensionComparisons } from "./extensions-live.js";
import { postgresCatalogSQL, postgresTarget } from "sql-ddl-kit";
import { testRelationships } from "./relationships-live.js";
import { generateJsonSchema } from "../dist/index.js";
import { fixtures } from "../../core/test/real/fetch.js";
import { fixture } from "../../core/test/large-fixture.js";
import { numericCases } from "./numeric-live.js";

const versions = [
  "postgres:18",
  "postgres:19",
  "mysql:8.4",
  "mysql:9.7",
  "mysql:26.7",
  "mysql:26.10",
];
const servers = process.argv.length > 2 ? process.argv.slice(2) : versions;
for (const server of servers)
  assert(versions.includes(server), "Unknown server " + server);
const cache =
  process.env.JSON_SCHEMA_FIXTURE_CACHE ||
  mkdtempSync(join(tmpdir(), "ddl-schema-"));
let active;
function cleanup() {
  if (active) spawnSync("docker", ["rm", "-f", active]);
  active = undefined;
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    cleanup();
    process.exit(1);
  });
try {
  for (const server of servers) {
    try {
      await exercise(server);
    } finally {
      cleanup();
    }
  }
} finally {
  if (!process.env.JSON_SCHEMA_FIXTURE_CACHE)
    rmSync(cache, { recursive: true, force: true });
}

async function exercise(server) {
  const [db, version] = server.split(":");
  const pg = db === "postgres";
  const dialect = pg ? "postgresql" : "mysql";
  const target = { dialect, version };
  const env = pg
    ? [
        "-e",
        "POSTGRES_HOST_AUTH_METHOD=trust",
        "pgvector/pgvector:pg" + version,
      ]
    : [
        "--tmpfs",
        "/var/lib/mysql:rw,size=1g",
        "-e",
        "MYSQL_ALLOW_EMPTY_PASSWORD=yes",
        "-e",
        "MYSQL_DATABASE=ddl_test",
        server,
      ];
  active = execFileSync(
    "docker",
    ["run", "-d", "--rm", "--network", "none", ...env],
    { encoding: "utf8" },
  ).trim();
  const client = pg
    ? [
        "psql",
        "-U",
        "postgres",
        "-XqAt",
        "-F",
        "\t",
        "-v",
        "ON_ERROR_STOP=1",
        "-v",
        "VERBOSITY=verbose",
      ]
    : [
        "mysql",
        "--default-character-set=utf8mb4",
        "-NBr",
        "-uroot",
        "ddl_test",
      ];
  function query(sql) {
    const proc = spawnSync("docker", ["exec", "-i", active, ...client], {
      input:
        (pg
          ? "SET client_min_messages=error;"
          : "SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';") +
        "\n" +
        sql,
      encoding: "utf8",
      maxBuffer: 32e6,
      timeout: 120000,
    });
    if (proc.error) throw proc.error;
    return proc;
  }
  function run(sql) {
    const proc = query(sql);
    assert.equal(proc.status, 0, proc.stderr.slice(-1000));
    return proc.stdout.trimEnd();
  }
  for (let i = 0; i < 120; i++) {
    const ready = spawnSync("docker", [
      "exec",
      active,
      "sh",
      "-c",
      "case $(cat /proc/1/comm) in postgres|mysqld) exit 0;; *) exit 1;; esac",
    ]);
    if (ready.status === 0 && query("SELECT 1;").status === 0) break;
    await sleep(1000);
  }
  const actual = run("SELECT VERSION();");
  assert(actual.startsWith((pg ? "PostgreSQL " : "") + version + "."), actual);
  console.log(server, actual);
  liveJson(target, run);
  const validators = {
    "2020-12": formats(new Ajv2020()),
    7: formats(new Ajv()),
  };
  // Validate the serialized schema a consumer sees, including both drafts.
  function schema(ddl, mode, draft = "2020-12", options = target) {
    return JSON.parse(
      JSON.stringify(
        generateJsonSchema(ddl, { ...options, mode, draft }).schemas,
      ),
    );
  }
  function validate(ddl, table, mode, options) {
    const checks = Object.entries(validators).map(([draft, ajv]) => {
      const value = schema(ddl, mode, draft, options)[table];
      assert(value, table);
      assert.equal(
        value.$schema,
        draft === "7"
          ? "http://json-schema.org/draft-07/schema#"
          : "https://json-schema.org/draft/2020-12/schema",
      );
      return ajv.compile(value);
    });
    return (row, expected) => {
      for (const check of checks)
        assert.equal(
          check(row),
          expected,
          JSON.stringify({ server, table, mode, row, errors: check.errors }),
        );
    };
  }
  let cases = 0;
  // Each expected failure must be a database constraint or type error. A
  // syntax, connectivity, or fixture error must never count as a rejection.
  function compare(check, payload, statement, expected) {
    const proc = query("BEGIN; " + statement + "; ROLLBACK;");
    if (proc.status !== 0)
      assert.match(
        proc.stderr,
        pg
          ? /ERROR:\s+(?:(?:22|23)[A-Z0-9]{3}|428C9|54000(?=: vector cannot have more than 16000 dimensions)):/
          : /ERROR (?:1048|1264|1265|1364|1406|3105|3819|6138) /,
        statement + " " + proc.stderr,
      );
    assert.equal(proc.status === 0, expected, statement + " " + proc.stderr);
    check(payload, expected);
    cases++;
  }
  // Values are fixed test literals, never arbitrary user input.
  function literal(value) {
    if (value === null) return "NULL";
    if (typeof value === "number") return String(value);
    assert.doesNotMatch(value, /['\\]/);
    return "'" + value + "'";
  }
  function insert(table, row) {
    return (
      "INSERT INTO " +
      table +
      " (" +
      Object.keys(row) +
      ") VALUES (" +
      Object.values(row).map(literal) +
      ")"
    );
  }

  numericCases({ target, pg, run, validate, compare, literal });

  const numeric = pg ? "BIGINT" : "BIGINT UNSIGNED";
  const id = pg ? "INT GENERATED ALWAYS AS IDENTITY" : "INT AUTO_INCREMENT";
  const ddl =
    (pg ? "CREATE TYPE publication AS ENUM ('draft','live');" : "") +
    "CREATE TABLE articles (id " +
    id +
    " PRIMARY KEY, title VARCHAR(8) NOT NULL CHECK(CHAR_LENGTH(title)>=2), " +
    "state " +
    (pg ? "publication" : "ENUM('draft','live')") +
    " NOT NULL DEFAULT 'draft', " +
    "quota " +
    numeric +
    " NOT NULL, amount DECIMAL(5,2) NOT NULL, units SMALLINT NOT NULL DEFAULT 1 CHECK(units>=1));" +
    "ALTER TABLE articles ADD COLUMN rating INT CHECK(rating BETWEEN 1 AND 5);";
  run(ddl);
  const add = validate(ddl, "articles", "insert");
  const edit = validate(ddl, "articles", "update");
  const select = validate(ddl, "articles", "select");
  const base = {
    title: "Hello",
    quota: pg ? "9223372036854775807" : "18446744073709551615",
    amount: "999.99",
  };
  const { title, ...missing } = base;
  const probes = [
    [base, true],
    [missing, false],
    [{ ...base, title: null }, false],
    ...["A", "AB", "😀😀", "12345678", "123456789"].map((title) => [
      { ...base, title },
      [...title].length >= 2 && [...title].length <= 8,
    ]),
    [{ ...base, state: "live" }, true],
    [{ ...base, state: "removed" }, false],
    [{ ...base, state: null }, false],
    [{ ...base, quota: pg ? "-9223372036854775808" : "0" }, true],
    [{ ...base, quota: pg ? "-9223372036854775809" : "-1" }, false],
    [
      { ...base, quota: pg ? "9223372036854775808" : "18446744073709551616" },
      false,
    ],
    [{ ...base, amount: "-999.99" }, true],
    [{ ...base, amount: "1000.00" }, false],
    ...[0, 1, 32767, 32768].map((units) => [
      { ...base, units },
      units >= 1 && units <= 32767,
    ]),
    ...[null, 0, 1, 3, 5, 6].map((rating) => [
      { ...base, rating },
      rating === null || (rating >= 1 && rating <= 5),
    ]),
  ];
  for (const [row, ok] of probes)
    compare(add, row, insert("articles", row), ok);
  run(insert("articles", base) + ";");
  for (const [field, value, ok] of [
    ["rating", 5, true],
    ["rating", null, true],
    ["rating", 6, false],
    ["title", "x", false],
    ["state", "live", true],
    ["state", null, false],
  ]) {
    compare(
      edit,
      { [field]: value },
      "UPDATE articles SET " + field + "=" + literal(value),
      ok,
    );
  }
  const [pk, name, state, quota, amount, units, rating] = run(
    "SELECT id,title,state,quota,amount,units,COALESCE(rating,-1) FROM articles;",
  ).split("\t");
  assert.equal(state, "draft");
  assert.equal(rating, "-1");
  assert.equal(quota, base.quota);
  select(
    {
      id: Number(pk),
      title: name,
      state,
      quota,
      amount,
      units: Number(units),
      rating: null,
    },
    true,
  );
  // These are API policies. Servers can allow explicit auto-increment keys.
  add({ ...base, id: 123 }, false);
  edit({ id: 123 }, false);
  edit({}, false);

  const editions = readFileSync(
    new URL(
      "../../core/test/complex/path-" + dialect + ".sql",
      import.meta.url,
    ),
    "utf8",
  );
  run(editions);
  const createDoc = validate(editions, "editions", "insert");
  const readDoc = validate(editions, "editions", "select");
  compare(
    createDoc,
    { metadata: {}, edition_code: "forged" },
    "INSERT INTO editions(metadata,edition_code) VALUES ('{}','forged')",
    false,
  );
  compare(
    createDoc,
    {},
    "INSERT INTO editions " + (pg ? "DEFAULT VALUES" : "() VALUES ()"),
    false,
  );
  for (const metadata of [
    { path: "A/B", nested: [{ value: 2 }] },
    {},
    [1, "ok"],
    null,
  ]) {
    // SQL NULL and JSON null are distinct. Persist null as the JSON token.
    const expr = literal(JSON.stringify(metadata));
    const statement = "INSERT INTO editions(metadata) VALUES (" + expr + ")";
    compare(createDoc, { metadata }, statement, true);
    const row = run(
      statement +
        "; SELECT " +
        (pg
          ? "row_to_json(d)"
          : "JSON_OBJECT('id',id,'metadata',metadata,'edition_code',edition_code)") +
        " FROM editions d ORDER BY id DESC LIMIT 1;",
    );
    const doc = JSON.parse(row);
    assert.deepEqual(doc.metadata, metadata);
    readDoc(doc, true);
  }

  if (pg) {
    const vector =
      "CREATE EXTENSION vector; CREATE DOMAIN positives AS INT NOT NULL CHECK (VALUE>0); CREATE TABLE items (n positives, embedding vector(3) NOT NULL, tags text[] NOT NULL);";
    run(vector);
    const check = validate(vector, "items", "insert");
    // A fresh application receives only the table declaration and the exported
    // catalog, without replaying the extension or domain definitions.
    const catalogTarget = postgresTarget(JSON.parse(run(postgresCatalogSQL)));
    const fromCatalog = validate(
      vector.slice(vector.indexOf("CREATE TABLE")),
      "items",
      "insert",
      catalogTarget,
    );
    for (const [n, embedding, ok] of [
      [1, [1, 2, 3], true],
      [0, [1, 2, 3], false],
      [null, [1, 2, 3], false],
      [1, [1, 2], false],
      [1, [1, 2, 3, 4], false],
    ]) {
      const payload = { n, embedding, tags: ["sql", null] };
      fromCatalog(payload, ok);
      compare(
        check,
        payload,
        "INSERT INTO items VALUES (" +
          literal(n) +
          "," +
          literal(JSON.stringify(embedding)) +
          ",ARRAY['sql',NULL])",
        ok,
      );
    }
    extensionComparisons({ run, compare, validate, literal });
    console.log(
      server,
      "pgvector",
      run("SELECT extversion FROM pg_extension WHERE extname='vector'"),
    );
  } else if (version === "8.4") {
    const vector = "CREATE TABLE items(embedding VECTOR(3) NOT NULL);";
    const rejected = query(vector);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /ERROR 1064 .*VECTOR/i);
    assert.throws(() => schema(vector, "insert"), /VECTOR is not available/);
  } else {
    // MySQL VECTOR(n) specifies a maximum. pgvector vector(n) is fixed-size.
    const vector = "CREATE TABLE items(embedding VECTOR(3) NOT NULL);";
    run(vector);
    const check = validate(vector, "items", "insert");
    for (const embedding of [[], [1], [1, 2, 3], [1, 2, 3, 4]]) {
      compare(
        check,
        { embedding },
        "INSERT INTO items VALUES (STRING_TO_VECTOR(" +
          literal(JSON.stringify(embedding)) +
          "))",
        embedding.length >= 1 && embedding.length <= 3,
      );
    }
  }
  console.log(
    server,
    cases,
    "transactional payload comparisons passed for both drafts",
  );

  function catalog(name, ddl, stage) {
    const writable = pg
      ? "is_identity = 'NO' AND is_generated = 'NEVER'"
      : "extra NOT LIKE '%auto_increment%' AND extra NOT LIKE '%STORED GENERATED%' AND extra NOT LIKE '%VIRTUAL GENERATED%'";
    const rows = run(`
      SELECT table_name, column_name, is_nullable,
        CASE WHEN is_nullable='NO' AND column_default IS NULL AND ${writable} THEN 1 ELSE 0 END,
        CASE WHEN data_type IN ('varchar','character varying','char','character')
          THEN character_maximum_length ELSE 0 END
      FROM information_schema.columns WHERE table_schema='${name}';`);
    const columns = rows.split("\n").map((row) => row.split("\t"));
    const model = schema(ddl, "select");
    const inserts = schema(ddl, "insert");
    const ajv = validators["2020-12"];
    const expected = new Set(columns.map(([t, c]) => t + "." + c));
    const actual = new Set();
    for (const [table, definition] of Object.entries(model)) {
      ajv.compile(definition);
      assert.deepEqual(
        new Set(definition.required),
        new Set(Object.keys(definition.properties)),
        table,
      );
      for (const column of Object.keys(definition.properties))
        actual.add(table + "." + column);
    }
    assert.deepEqual(actual, expected);
    for (const [t, c, nullable, required, width] of columns) {
      const key = t + "." + c;
      const check = ajv.compile(model[t].properties[c]);
      assert.equal(check(null), nullable === "YES", key + " nullability");
      assert.equal(
        (inserts[t].required ?? []).includes(c),
        required === "1",
        key + " insert requirement",
      );
      if (Number(width) > 0 && Number(width) <= 65535) {
        assert(
          !check("x".repeat(Number(width) + 1)),
          key + " should reject oversized text",
        );
      }
    }
    console.log(
      server,
      stage,
      Object.keys(model).length,
      "tables",
      columns.length,
      "columns, nullability, text bounds and insert requirements matched",
    );
    return model;
  }
  function create(name) {
    run((pg ? "CREATE SCHEMA " : "CREATE DATABASE ") + name + ";");
    return pg ? "SET search_path=" + name + ";\n" : "USE " + name + ";\n";
  }
  const upstream = create("upstream");
  const [quartz, ...migrations] = fixtures(db, cache);
  // Only use static upstream migrations. The other files use dynamic SQL in
  // MySQL, which cannot be reconstructed by passing the source to buildSchema.
  const subset = migrations.filter(({ file }) =>
    /-(000003|000004|000005|000015|000019|000023|000084|000093|000098|000099|000101|000109)_/.test(
      file,
    ),
  );
  const up = subset.filter(({ file }) => file.endsWith(".up.sql"));
  const down = subset.filter(({ file }) => file.endsWith(".down.sql"));
  assert.equal(up.length, 12);
  assert.equal(down.length, 2);
  const replay = up.filter(({ file }) =>
    down.some((d) => d.file === file.replace(".up.", ".down.")),
  );
  let history = "";
  let baseline;
  for (const [stage, files] of [
    ["forward", [quartz, ...up]],
    ["rollback", down],
    ["reapply", replay],
  ]) {
    const sql = files.map((f) => f.sql).join("\n");
    run(upstream + sql);
    history += "\n" + sql.replace(/\bCOMMIT\s*;/gi, "");
    const model = catalog("upstream", history, "Quartz + Mattermost " + stage);
    if (stage === "forward") baseline = model;
    if (stage === "reapply") assert.deepEqual(model, baseline);
  }
  const zabbix = fixture(dialect, cache);
  run(create("zabbix") + zabbix);
  assert.equal(Object.keys(catalog("zabbix", zabbix, "Zabbix")).length, 203);
  const joins = create("joined_rows");
  testRelationships(target, (sql) => run(joins + sql));
}
