import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { fixture } from "./large-fixture.js";
import { parse, generate, validateSchema, buildSchema } from "../dist/index.js";
const [id, image, cache] = process.argv.slice(2),
  [db, version] = image.split(":"),
  pg = db === "postgres",
  dialect = pg ? "postgresql" : "mysql",
  target = { dialect, version };
const sql = fixture(dialect, cache),
  ast = parse(sql, target),
  schema = buildSchema(sql, target);
assert.equal(ast.length, 787);
assert.equal(schema.tables.length, 203);
assert.equal(schema.indexes.length, 312);
assert.equal(schema.relationships.length, 272);
const validation = validateSchema(sql, target);
assert(validation.valid, JSON.stringify(validation.diagnostics.slice(0, 3)));
function inspect(name, ddl) {
  const prefix = pg
    ? "create schema " + name + "; set search_path=" + name + ";"
    : "create database " + name + ";use " + name + ";";
  const query = `
select 'C',table_name,column_name,ordinal_position,${pg ? "data_type" : "column_type"},is_nullable,character_maximum_length,numeric_precision,numeric_scale,column_default from information_schema.columns where table_schema='${name}';
select 'F',table_name,constraint_name,column_name,${pg ? "position_in_unique_constraint" : "referenced_table_name,referenced_column_name"} from information_schema.key_column_usage where table_schema='${name}' and position_in_unique_constraint is not null;
${pg ? `select 'I',tablename,indexname,replace(indexdef,'${name}.','') from pg_indexes where schemaname='${name}';` : `select 'I',table_name,index_name,seq_in_index,column_name,non_unique from information_schema.statistics where table_schema='${name}';`}
select 'R',constraint_name,unique_constraint_name,update_rule,delete_rule from information_schema.referential_constraints where constraint_schema='${name}';`;
  const res = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? [
            "psql",
            "-U",
            "postgres",
            "-XqAt",
            "-F",
            "\t",
            "-v",
            "ON_ERROR_STOP=1",
          ]
        : ["mysql", "-uroot", "-NBr"]),
    ],
    {
      input: prefix + "\n" + ddl + "\n" + query,
      encoding: "utf8",
      maxBuffer: 32e6,
    },
  );
  assert.equal(res.status, 0, res.stderr.slice(-1000));
  return res.stdout.trimEnd().split("\n").sort();
}
const original = inspect("ddl_src", sql),
  replay = inspect("ddl_dst", generate(ast, target));
assert.equal(original.length, replay.length);
original.forEach((row, i) => assert.equal(replay[i], row));
const names = (k) =>
  new Set(
    original
      .filter((r) => r.startsWith(k + "\t"))
      .map((r) => r.split("\t").slice(1, 3).join(".")),
  );
const columns = names("C"),
  indexes = names("I"),
  keys = names("F");
assert.deepEqual(
  columns,
  new Set(
    schema.tables.flatMap((t) => t.columns.map((c) => t.name + "." + c.name)),
  ),
);
assert.deepEqual(
  keys,
  new Set(schema.relationships.map((f) => f.from + "." + f.name)),
);
for (const i of schema.indexes)
  assert(indexes.has(i.table + "." + i.name), String(i.name));
console.log(
  image,
  "Zabbix matched 203 tables,",
  columns.size,
  "columns, 312 explicit indexes, 272 foreign keys",
);
