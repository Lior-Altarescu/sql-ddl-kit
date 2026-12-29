import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "../dist/index.js";
import { postgresMigration, mysqlMigration } from "./migrations-advanced.js";
const [id, image] = process.argv.slice(2),
  pg = image.startsWith("postgres:");
const target = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
};
const ddl = pg ? postgresMigration : mysqlMigration;
const run = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? [
            "psql",
            "-XqAt",
            "-F",
            "|",
            "-U",
            "postgres",
            "-v",
            "ON_ERROR_STOP=1",
          ]
        : ["mysql", "-uroot", "-NBr", "ddl_test"]),
    ],
    { input, encoding: "utf8", stdio: "pipe" },
  )
    .trim()
    .replaceAll("\t", "|")
    .split("\n");
const query = pg
  ? `
SELECT table_schema,table_name,column_name,ordinal_position,is_generated,is_identity FROM information_schema.columns WHERE table_schema IN ('migration_src','migration_dst');
SELECT r.relname,c.conname,c.convalidated FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname IN ('migration_src','migration_dst') AND c.contype IN ('f','c');
SELECT indexname FROM pg_indexes WHERE schemaname IN ('migration_src','migration_dst') AND indexname NOT LIKE '%_pkey';`
  : `
SELECT table_name,column_name,ordinal_position FROM information_schema.columns WHERE table_schema=database();
SELECT index_name,column_name,seq_in_index FROM information_schema.statistics WHERE table_schema=database() AND table_name='changes';
SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema=database() AND constraint_type IN ('CHECK','FOREIGN KEY');`;
for (const sql of [ddl, generate(parse(ddl, target), target)]) {
  const model = buildSchema(sql, target);
  const expected = [];
  for (const t of model.tables) {
    t.columns.forEach((c, i) =>
      expected.push(
        [
          ...t.name,
          c.name,
          i + 1,
          ...(pg
            ? [
                c.constraints.some((k) => k.kind === "Generated")
                  ? "ALWAYS"
                  : "NEVER",
                c.constraints.some((k) => k.kind === "Identity") ? "YES" : "NO",
              ]
            : []),
        ].join("|"),
      ),
    );
    for (const k of [
      ...t.constraints,
      ...t.columns.flatMap((c) => c.constraints),
    ])
      if (k.kind === "Check" || k.kind === "ForeignKey")
        expected.push(
          pg
            ? [t.name.at(-1), k.name, k.notValid ? "f" : "t"].join("|")
            : k.name,
        );
  }
  for (const i of model.indexes)
    if (pg) expected.push(i.name[0]);
    else if (i.table[0] === "changes")
      i.columns.forEach((c, n) =>
        expected.push([i.name[0], c.name, n + 1].join("|")),
      );
  if (!pg) expected.push("PRIMARY|id|1");
  const actual = pg
    ? run("BEGIN;" + sql + query + "ROLLBACK;")
    : run(
        "CREATE DATABASE migration_ddl;USE migration_ddl;" +
          sql +
          query +
          "DROP DATABASE migration_ddl;",
      );
  assert.deepEqual(actual.sort(), expected.sort());
}
console.log(
  image,
  "advanced ALTER and dependency replay matched both original and regenerated migrations",
);
