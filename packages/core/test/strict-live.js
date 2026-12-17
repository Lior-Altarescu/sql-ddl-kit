import { spawnSync } from "node:child_process";
import {
  validateSchema,
  generate,
  parse,
  SqlSyntaxError,
} from "../dist/index.js";
import assert from "node:assert/strict";
const [id, image] = process.argv.slice(2),
  [db, version] = image.split(":"),
  pg = db === "postgres";
const target = { dialect: pg ? "postgresql" : "mysql", version };
let seed = 0x5eed;
function pick(values) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return values[Math.floor((seed / 2 ** 32) * values.length)];
}
const invalidOperands = [
  "",
  "a +",
  "ABS(a,)",
  "WHEN",
  "THEN",
  "ELSE",
  "SELECT",
  "FROM",
  "WHERE",
  "CASE WHEN THEN THEN a ELSE 0 END",
].map((expr) => `a int, b int GENERATED ALWAYS AS (${expr}) STORED`);
const bodies = [
  ...invalidOperands,
  "a int, b int GENERATED ALWAYS AS (CASE WHEN a > 0 THEN a ELSE 0 END) STORED",
  "a int CHECK(missing>0)",
  "a int, CHECK(missing>0)",
  "a int DEFAULT (missing + 1)",
  "a int, b int DEFAULT (a+1)",
  "a int DEFAULT (b+1), b int",
  "a int DEFAULT (a+1)",
  "a int, b int CHECK(a>0)",
  "a int CHECK(SUM(a)>1)",
  ...(pg
    ? [
        "a nonexistent_type",
        "a integer[] CHECK(a[true]>0)",
        "a integer[] CHECK(a[1.5]>0)",
        "a integer[] CHECK(a['bad']>0)",
        "a int CHECK(a IN (1,'bad'))",
        "a int CHECK(a BETWEEN 'bad' AND 4)",
        "a int CHECK(CASE a WHEN 'bad' THEN true ELSE false END)",
        "a int DEFAULT '1_'",
        "a int DEFAULT '0x_FF'",
        "a smallint DEFAULT '-0x8001'",
        "a boolean DEFAULT 'o'",
        "a uuid DEFAULT 'bad'",
        "a uuid DEFAULT '{12345678-1234-5678-ABCD-123456789012}'",
        'a jsonb DEFAULT \'{"key":"\\u0000"}\'',
        "a text DEFAULT ('a'::phantom)",
      ]
    : [
        "a int, b int AS(a DIV 2)",
        "a int CHECK(a<=>NULL)",
        "a int, b int AS(a XOR 2)",
        "a int CHECK(a>0 && a<10)",
        "a int CHECK(!a)",
        "a int default (b+1),b int AS (1+1)",
        "a int default (b+1),b int default (1+2)",
        "a int, b int default(a*2)",
      ]),
];
for (let i = 0; i < 180; i++) {
  const type = pick(["int", "smallint", "bigint", "decimal(9,2)"]);
  const x = pick(["a", "b", "missing", "a", "b"]),
    op = pick(["+", "-", "*", "/"]),
    n = pick([1, 5, 11, 29]);
  const f = pick(["ABS", "ROUND", "COALESCE", "NULLIF"]);
  const expr =
    f +
    "(" +
    x +
    op +
    n +
    (f === "COALESCE" || f === "NULLIF" ? ",0" : "") +
    ")";
  const dest = pick(["integer", "decimal(15,3)", "bigint", "varchar(40)"]);
  bodies.push(
    "a " +
      type +
      ",b int," +
      pick([
        "CHECK (" + expr + ">=0)",
        "c " + dest + " GENERATED ALWAYS AS (" + expr + ") STORED",
        "c " + dest + " DEFAULT (" + expr + ")",
      ]),
  );
}
const sql = bodies.map((b, i) => "CREATE TABLE strict_" + i + " (" + b + ");");
function accepted(lines) {
  const query = pg
    ? "SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relname ~ '^strict_[0-9]+$';"
    : "SELECT table_name FROM information_schema.tables WHERE table_schema=database() AND table_name REGEXP '^strict_[0-9]+$';";
  const input =
    [
      ...lines,
      query,
      ...bodies.map((_, i) => "DROP TABLE IF EXISTS strict_" + i + ";"),
    ].join("\n") + "\n";
  const r = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres"]
        : ["mysql", "-fNB", "-uroot", "ddl_test"]),
    ],
    { input, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  const names = new Set(r.stdout.trim().split("\n"));
  assert.ok(
    names.size > 10 && names.size < bodies.length,
    r.stderr.slice(0, 200),
  );
  return names;
}
const live = accepted(sql),
  diff = [],
  replay = [];
for (const [i, ddl] of sql.entries()) {
  let actual, codes;
  try {
    const r = validateSchema(ddl, target);
    actual = r.valid;
    codes = r.diagnostics.map((d) => d.code);
    if (actual) replay.push(generate(parse(ddl, target), target));
  } catch (e) {
    if (!(e instanceof SqlSyntaxError)) throw e;
    actual = false;
    codes = [e.message];
  }
  const expected = live.has("strict_" + i);
  if (i < invalidOperands.length) {
    assert.equal(expected, false, ddl);
    assert.throws(() => parse(ddl, target), SqlSyntaxError, ddl);
  }
  if (actual !== expected) diff.push({ ddl, expected, actual, codes });
}
console.log(image, sql.length, "seeded DDL checks", diff.length, "differences");
if (diff.length) {
  console.log(JSON.stringify(diff.slice(0, 12)));
  process.exitCode = 1;
} else assert.deepEqual(accepted(replay), live);
