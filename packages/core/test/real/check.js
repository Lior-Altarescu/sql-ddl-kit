import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { parse, generate, buildSchema } from "../../dist/index.js";
import { fixtures } from "./fetch.js";
const [id, image, cache] = process.argv.slice(2),
  [db, version] = image.split(":"),
  pg = db === "postgres";
const target = { dialect: pg ? "postgresql" : "mysql", version };
const [quartz, ...migrations] = fixtures(db, cache);
function run(sql, schema) {
  const result = execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? [
            "psql",
            "-XqAt",
            "-U",
            "postgres",
            "-F",
            "\t",
            "-v",
            "ON_ERROR_STOP=1",
          ]
        : ["mysql", "-uroot", "-NB", "ddl_test"]),
    ],
    {
      input:
        (pg ? "SET client_min_messages=error; " : "") +
        (schema
          ? pg
            ? "SET search_path TO " + schema + ";"
            : "USE " + schema + ";"
          : "") +
        "\n" +
        sql,
      encoding: "utf8",
    },
  );
  return result.trimEnd();
}
// The MySQL files use conditional PREPARE/EXECUTE. Read the executed branch
// from this connection only, inside the disposable server.
function upstream(files, stage) {
  const original = files.map((f) => f.sql).join("\n");
  const marker = "__executed_branch__";
  const logged = pg
    ? original
    : `SET GLOBAL log_output='TABLE';
 SET GLOBAL general_log=ON;
 ${original}
 SET GLOBAL general_log=OFF;
 SELECT CONCAT('${marker}',argument) FROM mysql.general_log
 WHERE thread_id=connection_id() AND command_type='Execute' ORDER BY event_time;`;
  const results = run(logged, "upstream");
  const branches = results
    .split("\n")
    .filter((line) => line.startsWith(marker))
    .map((line) => line.slice(marker.length));
  const ddl = files
    .map(({ file, sql }) => {
      if (file === quartz.file) return sql.replace(/commit;\s*$/i, "");
      if (pg || !sql.includes("PREPARE ")) return sql;
      const statements = [sql.slice(0, sql.indexOf("SET @preparedStatement"))];
      for (const _ of sql.matchAll(/^EXECUTE /gm)) {
        const executed = branches.shift();
        assert.ok(
          executed && sql.includes(executed),
          file + " missing executed branch",
        );
        if (/^SELECT 1;?$/i.test(executed)) {
          console.log(image, stage, file, "executed SELECT 1");
          continue;
        }
        assert.match(executed, /^(ALTER TABLE|CREATE (FULLTEXT )?INDEX) /i);
        statements.push(executed.replace(/;?$/, ";"));
      }
      return statements.join("\n");
    })
    .join("\n");
  assert.equal(branches.length, 0);
  return ddl;
}
for (const schema of ["upstream", "replayed"]) {
  run(pg ? "CREATE SCHEMA " + schema + ";" : "CREATE DATABASE " + schema + ";");
}
const forward = migrations.filter((f) => f.file.endsWith(".up.sql"));
const rollback = migrations.filter((f) => f.file.endsWith(".down.sql"));
const reapply = forward.filter((f) =>
  rollback.some((r) => r.file === f.file.replace(".up.sql", ".down.sql")),
);
let all = "";
let initial;
for (const [stage, files] of [
  ["forward", [quartz, ...forward]],
  ["rollback", rollback],
  ["reapply", reapply],
]) {
  const sql = upstream(files, stage);
  all += sql + "\n";
  const ast = parse(sql, target);
  run(generate(ast, target), "replayed");
  const snapshot = compare(stage, buildSchema(all, target));
  if (stage === "forward") initial = snapshot;
  if (stage === "reapply")
    assert.deepEqual(
      snapshot,
      initial,
      "Reapplying migrations changed the visible schema",
    );
}
function catalog(schema) {
  const filter = pg
    ? "table_schema=current_schema()"
    : "table_schema=database()";
  const queries = {
    columns: `SELECT table_name,ordinal_position,row_number() over(partition by table_name order by ordinal_position),column_name,data_type,is_nullable,coalesce(character_maximum_length,0),coalesce(numeric_precision,0),coalesce(numeric_scale,0),coalesce(column_default,'<null>') FROM information_schema.columns WHERE ${filter};`,
    keys: `SELECT table_name,column_name,ordinal_position FROM information_schema.key_column_usage WHERE ${filter} AND constraint_name ${pg ? "LIKE '%_pkey'" : "='PRIMARY'"};`,
    indexes: pg
      ? `SELECT t.relname,i.relname,a.amname,replace(pg_get_indexdef(i.oid,0,false),' ON '||current_schema()||'.',' ON ') FROM pg_index x JOIN pg_class t ON x.indrelid=t.oid JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_am a ON i.relam=a.oid WHERE t.relnamespace=current_schema()::regnamespace AND NOT x.indisprimary;`
      : `SELECT table_name,index_name,lower(index_type),seq_in_index,column_name,non_unique FROM information_schema.statistics WHERE ${filter} AND index_name!='PRIMARY';`,
    foreign: pg
      ? `SELECT t.relname,a.attname,f.n,r.relname,b.attname FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_class r ON r.oid=k.confrelid CROSS JOIN LATERAL unnest(k.conkey,k.confkey) WITH ORDINALITY f(src,dst,n) JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=f.src JOIN pg_attribute b ON b.attrelid=r.oid AND b.attnum=f.dst WHERE k.contype='f' AND t.relnamespace=current_schema()::regnamespace;`
      : `SELECT table_name,column_name,ordinal_position,referenced_table_name,referenced_column_name FROM information_schema.key_column_usage WHERE ${filter} AND referenced_table_name IS NOT NULL;`,
  };
  const sections = run(
    Object.values(queries).join("\nSELECT '__next_section__';\n"),
    schema,
  ).split("__next_section__");
  assert.equal(sections.length, Object.keys(queries).length);
  return Object.fromEntries(
    Object.keys(queries).map((key, i) => [
      key,
      sections[i].split("\n").filter(Boolean).sort(),
    ]),
  );
}
function compare(stage, model) {
  const actual = catalog("upstream"),
    replayed = catalog("replayed");
  assert.deepEqual(replayed, actual);
  assert.deepEqual(
    model.relationships
      .flatMap((f) =>
        f.columns.map((c, i) =>
          [f.from[0], c, i + 1, f.table[0], f.references[i]].join("\t"),
        ),
      )
      .sort(),
    actual.foreign,
  );
  const pk = (t) =>
    [...t.constraints, ...t.columns.flatMap((c) => c.constraints)].find(
      (c) => c.kind === "PrimaryKey",
    )?.columns ?? [];
  const expectedKeys = model.tables
    .flatMap((t) => pk(t).map((c, i) => [t.name[0], c, i + 1].join("\t")))
    .sort();
  assert.deepEqual(expectedKeys, actual.keys);
  const types = pg
    ? {
        varchar: "character varying",
        char: "character",
        int: "integer",
        bool: "boolean",
      }
    : { integer: "int", boolean: "tinyint", numeric: "decimal" };
  const expectedCols = model.tables
    .flatMap((t) =>
      t.columns.map((c, i) => {
        const name = c.dataType.name.toLowerCase();
        const nullable =
          !pk(t).includes(c.name) &&
          !c.constraints.some((k) => k.kind === "NotNull");
        return [
          t.name[0],
          i + 1,
          c.name,
          types[name] ?? name,
          nullable ? "YES" : "NO",
          ["char", "varchar"].includes(name) ? c.dataType.arguments[0] : 0,
        ].join("\t");
      }),
    )
    .sort();
  assert.deepEqual(
    expectedCols,
    actual.columns
      .map((row) => {
        const fields = row.split("\t");
        // PostgreSQL keeps ordinal gaps after a drop. Compare visible order to the model.
        fields.splice(1, 1);
        if (
          !["character", "character varying", "varchar", "char"].includes(
            fields[3],
          )
        )
          fields[5] = "0";
        return fields.slice(0, 6).join("\t");
      })
      .sort(),
  );
  const indexes = model.indexes.map((i) =>
    [
      i.table[0],
      i.name[0],
      i.fulltext ? "fulltext" : (i.method ?? "btree"),
    ].join("\t"),
  );
  for (const i of model.implicitIndexes)
    indexes.push([i.table[0], i.name, "btree"].join("\t"));
  const actualIndexes = new Set(
    actual.indexes.map((r) => r.split("\t").slice(0, 3).join("\t")),
  );
  assert.deepEqual(indexes.sort(), [...actualIndexes].sort());
  console.log(
    image,
    stage,
    model.tables.length,
    "tables",
    actual.columns.length,
    "columns",
    indexes.length,
    "secondary indexes",
    model.relationships.length,
    "foreign keys matched",
  );
  return {
    ...actual,
    columns: actual.columns.map((row) => row.replace(/\t\d+\t/, "\t")).sort(),
  };
}
