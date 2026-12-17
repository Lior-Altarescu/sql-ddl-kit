import { installPostal } from "../postal.js";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  parse,
  generate,
  validateSchema,
  inferExpression,
} from "../../dist/index.js";
const [id, image] = process.argv.slice(2),
  pg = image.startsWith("postgres:");
const target = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
};
function run(client, input) {
  return execFileSync("docker", ["exec", "-i", id, ...client], {
    input,
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 32e6,
  }).trim();
}
function sql(input) {
  return run(
    pg
      ? ["psql", "-U", "postgres", "-XqAt", "-F", "\t", "-v", "ON_ERROR_STOP=1"]
      : [
          "mysql",
          "-uroot",
          "--default-character-set=utf8mb4",
          "-NBr",
          "ddl_test",
        ],
    input,
  );
}
const collations = sql(
  pg
    ? "select collname from pg_collation where collnamespace='pg_catalog'::regnamespace and collencoding in (-1,pg_char_to_encoding(current_setting('server_encoding'))) order by 1;"
    : "select collation_name from information_schema.collations order by 1;",
).split("\n");
const metadata = (name) =>
  pg
    ? `select a.attname,format_type(a.atttypid,null),coalesce(c.collname,'-') from pg_attribute a left join pg_collation c on c.oid=a.attcollation where a.attrelid='${name}'::regclass and a.attnum>0 order by a.attnum;`
    : `select column_name,data_type,coalesce(collation_name,'-'),coalesce(character_set_name,'-'),column_type like '%unsigned%' from information_schema.columns where table_schema=database() and table_name='${name}' order by ordinal_position;`;
function match(ddl, table, t = target) {
  const result = validateSchema(ddl, t);
  assert.equal(
    result.valid,
    true,
    JSON.stringify(result.diagnostics.slice(0, 3)),
  );
  const actual = sql(
    "drop table if exists " +
      table +
      ";" +
      generate(parse(ddl, t), t) +
      "\n" +
      metadata(table),
  ).split("\n");
  const expected = result.columns.map((c) =>
    [
      c.name,
      c.type,
      c.collation ?? "-",
      ...(pg ? [] : [c.charset ?? "-", Number(c.unsigned ?? false)]),
    ].join("\t"),
  );
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++)
    assert.equal(expected[i], actual[i], actual[i]);
}
match(
  "CREATE TABLE all_collations(" +
    collations
      .map(
        (c, i) =>
          "c" +
          i +
          " " +
          (pg ? 'text collate "' + c + '"' : "char(1) collate " + c),
      )
      .join(",") +
    ");",
  "all_collations",
);
console.log(image, collations.length, "column collations matched");
if (!pg) {
  match(
    "CREATE TABLE inherit_types(a varchar(10),b varchar(5) charset utf8mb4,c char(3) character set latin1,d char(4) collate latin1_bin,e varchar(20) binary,f char(3) byte,g varchar(9) charset binary,h int zerofill,i int unsigned,j int signed,k varchar(8) charset utf8) charset=utf8mb4 collate=utf8mb4_bin;",
    "inherit_types",
  );
  match(
    `SET SESSION sql_mode='ANSI'; CREATE TABLE "ansi_test" ("n" REAL, "a" VARCHAR(6), "b" VARCHAR(20) AS ("a" || 'x'));`,
    "ansi_test",
  );
  const columns = {
    u: "int unsigned",
    n: "int",
    a: "varchar(12) collate utf8mb4_general_ci",
    b: "varchar(12) collate utf8mb4_unicode_ci",
    s: "varchar(12) charset latin1",
    j: "json",
  };
  const exprs = [
    "u+n",
    "u-n",
    "u*n",
    "u/2",
    "u%2",
    "abs(u)",
    "-u",
    "cast(n as unsigned)",
    "u/u",
    "n%u",
    "u+1.5",
    "round(u)",
    "crc32(a)",
    "lower(a)",
    "concat(a,b)",
    "concat(a,s)",
    "concat(a,'x')",
    "j->>'$.x'",
    "json_unquote(j)",
    "sha2(s,256)",
    "a collate utf8mb4_bin",
    "_latin1'abc'",
  ];
  sql(
    "drop view if exists modes_view;drop table if exists mode_inputs;create table mode_inputs(" +
      Object.entries(columns)
        .map(([n, t]) => n + " " + t)
        .join(",") +
      ");",
  );
  for (const sqlMode of ["", "NO_UNSIGNED_SUBTRACTION", "ANSI"]) {
    const view = exprs.concat(sqlMode === "ANSI" ? ["a||'x'"] : []);
    const actual = sql(
      "SET sql_mode='" +
        sqlMode +
        "';CREATE OR REPLACE VIEW modes_view AS SELECT " +
        view.map((x, i) => x + " AS x" + i).join(",") +
        " FROM mode_inputs;" +
        metadata("modes_view"),
    ).split("\n");
    const mismatches = [];
    for (const [i, expr] of view.entries()) {
      const r = inferExpression(expr, { ...target, sqlMode }, { columns });
      const expected = [
        "x" + i,
        r.type,
        r.tree.collation ?? "-",
        r.tree.charset ?? "-",
        Number(r.tree.unsigned ?? false),
      ].join("\t");
      if (expected !== actual[i] || !r.valid)
        mismatches.push({
          expr,
          expected,
          actual: actual[i],
          diagnostics: r.diagnostics,
        });
    }
    assert.deepEqual(mismatches, [], JSON.stringify(mismatches));
  }
  assert.equal(
    sql(
      "SET sql_mode='NO_UNSIGNED_SUBTRACTION'; SELECT CAST(1 AS UNSIGNED)-2;",
    ),
    "-1",
  );
  assert.throws(
    () => sql("SET sql_mode=''; SELECT CAST(1 AS UNSIGNED)-2;"),
    (e) => e.stderr.includes("1690"),
  );
  const cases = [
    ["", "x int unsigned default -1"],
    ["", "x bigint unsigned default 18446744073709551615"],
    ["", "x bigint unsigned default 18446744073709551616"],
    ["", "x tinyint default 128"],
    ["", "x tinyint default -128"],
    ["", "x varchar(20) character set latin1 collate utf8mb4_bin"],
    ["", "x varchar(20) charset nonexistent"],
    ["", "x varchar(20) collate no_such_collation"],
    ["", "x varchar(16384) charset utf8mb4"],
    ["STRICT_TRANS_TABLES", "x varchar(16384) charset utf8mb4"],
    ["", "x varchar(5) default 'abcdef'"],
    ["", "x varchar(10) charset ascii default 'é'"],
    ["", "x varchar(6) charset utf8mb3 default '😀'"],
    ["NO_ZERO_DATE", "d date default '0000-00-00'"],
    ["STRICT_TRANS_TABLES,NO_ZERO_DATE", "d date default '0000-00-00'"],
    ["", "d date default '0000-00-00'"],
    ["STRICT_TRANS_TABLES,NO_ZERO_IN_DATE", "d date default '2025-00-01'"],
    ["ALLOW_INVALID_DATES", "d date default '2025-02-30'"],
    ["", "d date default '2025-02-30'"],
  ];
  for (const [mode, body] of cases) {
    const ddl = `SET sql_mode='${mode}'; CREATE TEMPORARY TABLE boundary_test(${body});`;
    let accepted = true;
    try {
      sql(ddl);
    } catch (e) {
      accepted = false;
    }
    assert.equal(validateSchema(ddl, target).valid, accepted, ddl);
  }
  console.log(
    image,
    "67 mode-dependent expression profiles and",
    cases.length,
    "boundary checks passed",
  );
} else {
  const ext = {
    ...target,
    extensions: ["citext", "hstore", "ltree", "cube", "vector"],
  };
  match(
    'CREATE TABLE plugin_data(a citext collate "C",b hstore,c cube,d ltree,v vector(3),h halfvec(3),sx sparsevec(3),p public.citext);',
    "plugin_data",
    ext,
  );
  const columns = {
    a: 'citext collate "C"',
    b: "hstore",
    c: "cube",
    d: "ltree",
    v: "vector(3)",
  };
  const exprs = [
    "lower(a)",
    "b->'name'",
    "c<->c",
    "d||d",
    "v<->v",
    "vector_dims(v)",
    'a collate "POSIX"',
  ];
  const actual = sql(
    "drop view if exists plugin_view;create view plugin_view as select " +
      exprs.map((x, i) => x + " AS x" + i).join(",") +
      " from plugin_data;" +
      metadata("plugin_view"),
  ).split("\n");
  for (const [i, expr] of exprs.entries()) {
    const r = inferExpression(expr, ext, { columns });
    assert.equal(r.valid, true, JSON.stringify(r.diagnostics));
    assert.equal(
      ["x" + i, r.type, r.tree.collation ?? "-"].join("\t"),
      actual[i],
      expr,
    );
  }
  assert.throws(
    () => sql(`select 'a' collate "C" = 'a' collate "POSIX";`),
    (e) => e.stderr.includes("collation mismatch"),
  );
  assert.equal(
    inferExpression(`'a' collate "C" = 'a' collate "POSIX"`, target).valid,
    false,
  );
  // Install a new SQL-only extension in this disposable container.
  run(["sh", "-ec", installPostal], "");
  const plugin = {
    extension: "ddl_postal",
    types: [{ name: "postal_code", collatable: true }],
    functions: [
      {
        name: "postal_label",
        kind: "scalar",
        minArgs: 1,
        maxArgs: 1,
        parameters: ["postal_code"],
        returns: "text",
        volatility: "immutable",
        generated: "allowed",
      },
    ],
  };
  const ddl =
    "CREATE EXTENSION ddl_postal;CREATE TABLE addresses(code postal_code,label text GENERATED ALWAYS AS (postal_label(code)) STORED);";
  const t = { ...target, plugins: [plugin] };
  const db = validateSchema(ddl, t);
  assert.equal(db.valid, true, JSON.stringify(db.diagnostics));
  assert.equal(db.columns[0].extension, "ddl_postal");
  assert.equal(
    sql(
      generate(parse(ddl, t), t) +
        " INSERT INTO addresses(code) VALUES ('abc12') RETURNING label;",
    ),
    "ABC12",
  );
  assert.throws(
    () => sql("INSERT INTO addresses(code) VALUES ('bad');"),
    (e) => e.stderr.includes("check constraint"),
  );
  console.log(
    image,
    "extension types, collations, operators and custom extension passed",
  );
}
