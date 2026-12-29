import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { parse, generate, buildSchema } from "../dist/index.js";
import { migration, objects } from "./migrations.js";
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
        ? [
            "psql",
            "-XqAt",
            "-F",
            "\t",
            "-U",
            "postgres",
            "-v",
            "ON_ERROR_STOP=1",
          ]
        : ["mysql", "-uroot", "-NB", "ddl_test"]),
    ],
    { input, encoding: "utf8" },
  ).trim();
}
const fixture = readFileSync(
  new URL(target.dialect + ".sql", import.meta.url),
  "utf8",
);
const emit = (sql) => generate(parse(sql, target), target);
run(emit(fixture));
run(objects(target));
run(emit(objects(target)));
const sql = migration(target),
  model = buildSchema(sql, target);
const filter = pg ? "table_schema='public'" : "table_schema=database()";
const columns =
  "SELECT table_name,column_name FROM information_schema.columns WHERE " +
  filter +
  " AND table_name IN ('renamed_entities','groups_a') ORDER BY table_name,ordinal_position";
const indexes = pg
  ? "SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid='renamed_entities'::regclass AND NOT i.indisprimary ORDER BY c.relname"
  : "SELECT index_name FROM information_schema.statistics WHERE table_schema=database() AND table_name='renamed_entities' AND index_name!='PRIMARY' ORDER BY index_name";
const fk =
  "SELECT column_name FROM information_schema.key_column_usage WHERE " +
  filter +
  " AND table_name='renamed_entities' AND constraint_name='category_fk'";
const length =
  "SELECT character_maximum_length FROM information_schema.columns WHERE " +
  filter +
  " AND table_name='renamed_entities' AND column_name='email'";
for (const script of [sql, emit(sql)]) {
  run(script);
  try {
    assert.equal(
      run(columns),
      model.tables
        .flatMap((t) => t.columns.map((c) => t.name[0] + "\t" + c.name))
        .join("\n"),
    );
    assert.equal(
      run(indexes),
      [
        ...model.indexes.map((i) => i.name[0]),
        ...model.implicitIndexes.map((i) => i.name),
      ]
        .sort()
        .join("\n"),
    );
    assert.equal(run(fk), model.relationships[0].columns[0]);
    assert.equal(
      run(length),
      model.getTable("renamed_entities").columns.at(-1).dataType.arguments[0],
    );
  } finally {
    run("DROP TABLE renamed_entities; DROP TABLE groups_a;");
  }
}
console.log(image, "original and generated migrations match catalog");
