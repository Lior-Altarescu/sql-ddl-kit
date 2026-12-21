import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { parse, generate, validateSchema } from "../dist/index.js";
import { constraintCases } from "./constraint-cases.js";
const [id, image] = process.argv.slice(2),
  [db, version] = image.split(":"),
  pg = db === "postgres";
const target = { dialect: pg ? "postgresql" : "mysql", version };
const { parent, cases } = constraintCases(pg, version);
function live(schema, statements) {
  const input = [
    pg
      ? "create schema " + schema + ";set search_path=" + schema + ";"
      : "create database " + schema + ";use " + schema + ";",
    parent,
    ...statements,
    pg
      ? "select relname from pg_class where relnamespace=current_schema()::regnamespace and relkind='r';"
      : "show tables;",
  ].join("\n");
  const r = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-U", "postgres", "-XqAt"]
        : ["mysql", "-uroot", "-NBrf"]),
    ],
    { encoding: "utf8", input },
  );
  assert.equal(r.status, 0, r.stderr);
  const names = new Set(r.stdout.trim().split("\n"));
  assert(names.has("parent"), r.stderr);
  return names;
}
const accepted = live(
  "ddl_constraints",
  cases.map((c) => c.sql),
);
const replay = live(
  "ddl_generated",
  cases
    .filter((c) => accepted.has(c.table))
    .map((c) => generate(parse(c.sql, target), target)),
);
const errors = [];
for (const { sql, accept, table } of cases) {
  const actual = accepted.has(table);
  const result = validateSchema(parent + sql, target);
  if (
    actual !== accept ||
    actual !== result.valid ||
    actual !== replay.has(table)
  )
    errors.push({
      sql,
      actual,
      accept,
      parsed: result.valid,
      replayed: replay.has(table),
      codes: result.diagnostics.map((d) => d.code),
    });
}
assert.deepEqual(errors, []);
console.log(
  image,
  cases.length,
  "constraint and storage cases matched, including replay of accepted DDL",
);

if (!pg) {
  // Invalid references only survive when the engine ignored the inline clause.
  const ddl = `
    CREATE TABLE fk_probe(
      x INT REFERENCES parent(id),
      y INT,
      FOREIGN KEY(y) REFERENCES parent(id)
    );
    ALTER TABLE fk_probe ADD COLUMN z INT REFERENCES parent(id);`;
  const result = spawnSync(
    "docker",
    ["exec", "-i", id, "mysql", "-uroot", "-NBrf", "ddl_constraints"],
    {
      encoding: "utf8",
      input:
        ddl +
        `
        INSERT INTO parent(id) VALUES (1);
        INSERT INTO fk_probe VALUES (1,1,1);
        INSERT INTO fk_probe VALUES (2,1,1);
        INSERT INTO fk_probe VALUES (1,2,1);
        INSERT INTO fk_probe VALUES (1,1,2);
        SELECT x,y,z FROM fk_probe ORDER BY x,y,z;
      `,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const errors = result.stderr.trim().split("\n");
  assert.equal(errors.length, version === "8.4" ? 1 : 3, result.stderr);
  for (const error of errors) assert.match(error, /^ERROR 1452 /);
  const rows = result.stdout.trim().split("\n");
  assert.deepEqual(
    rows,
    version === "8.4" ? ["1\t1\t1", "1\t1\t2", "2\t1\t1"] : ["1\t1\t1"],
  );
  console.log(image, "inline and table-level foreign key enforcement verified");
}
