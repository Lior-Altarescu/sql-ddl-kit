import { installPostal } from "./postal.js";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  discoverPostgresCatalog,
  postgresTarget,
  getCollations,
  getFunctions,
  getExtensionTypes,
  validateSchema,
  inferExpression,
} from "../dist/index.js";
const [id, image] = process.argv.slice(2);
const sql = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      "psql",
      "-XqAt",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  ).trim();
const client = {
  query: async (q) => ({ rows: [{ manifest: JSON.parse(sql(q)) }] }),
};
async function snapshot(label) {
  const m = await discoverPostgresCatalog(client);
  const encoded = JSON.stringify(m);
  const command = execFileSync(
    process.execPath,
    [new URL("../bin/pg-catalog.js", import.meta.url).pathname, "--sql"],
    { encoding: "utf8" },
  );
  assert.deepEqual(JSON.parse(sql(command)), m);
  assert.equal(JSON.stringify(await discoverPostgresCatalog(client)), encoded);
  const t = postgresTarget(JSON.parse(encoded));
  if (label === "selected") {
    const dir = mkdtempSync(join(tmpdir(), "ddl-cli-"));
    try {
      writeFileSync(
        join(dir, "psql"),
        '#!/bin/sh\nexec docker exec -i "$DB_CONTAINER" psql -U postgres "$@"\n',
        { mode: 0o700 },
      );
      const output = execFileSync(
        process.execPath,
        [new URL("../bin/pg-catalog.js", import.meta.url).pathname],
        {
          env: {
            ...process.env,
            DB_CONTAINER: id,
            PATH: dir + ":" + process.env.PATH,
          },
        },
      );
      const file = join(dir, "manifest.json");
      writeFileSync(file, output);
      assert.deepEqual(
        postgresTarget(JSON.parse(readFileSync(file, "utf8"))),
        t,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const counts = sql(
    `SELECT e.extname,count(*) filter(where d.classid='pg_type'::regclass),count(*) filter(where d.classid='pg_proc'::regclass),count(*) filter(where d.classid='pg_operator'::regclass),count(*) filter(where d.classid='pg_cast'::regclass) FROM pg_extension e LEFT JOIN pg_depend d ON d.refobjid=e.oid AND d.deptype='e' AND d.refclassid='pg_extension'::regclass GROUP BY e.extname ORDER BY 1`,
  );
  assert.equal(
    m.extensions
      .map((p) =>
        [
          p.extension,
          p.types.length,
          p.functions.length,
          p.operators.length,
          p.casts.length,
        ].join("|"),
      )
      .join("\n"),
    counts,
  );
  assert.equal(
    getCollations(t).length,
    +sql(
      "select count(*) from pg_collation where collencoding in (-1,pg_char_to_encoding(current_setting('server_encoding')))",
    ),
  );
  const f = getFunctions(t).filter((x) => x.extension);
  assert.equal(
    f.length,
    m.extensions.reduce((n, p) => n + p.functions.length, 0),
  );
  assert.equal(
    getExtensionTypes(t).length,
    m.extensions.reduce((n, p) => n + p.types.length, 0),
  );
  // Independently enumerate identities and signatures, including overloads with the same arity.
  const records = sql(`
 CREATE TEMP VIEW type_names AS SELECT oid,oid::regtype::text AS label FROM pg_type;
 SELECT e.extname,CASE d.classid
 WHEN 'pg_type'::regclass THEN 'T|'||t.typname
 WHEN 'pg_proc'::regclass THEN 'F|'||p.proname||'|'||array_to_string(array(select label from unnest(p.proargtypes) with ordinality a(id,idx) join type_names n on n.oid=a.id order by idx),',')||'|'||pr.label||'|'||p.provolatile::text
 WHEN 'pg_operator'::regclass THEN 'O|'||o.oprname||'|'||coalesce(l.label,'-')||'|'||coalesce(r.label,'-')||'|'||res.label
 WHEN 'pg_cast'::regclass THEN 'A|'||src.label||'|'||dst.label||'|'||c.castcontext::text END
 FROM pg_extension e JOIN pg_depend d ON d.refobjid=e.oid AND d.refclassid='pg_extension'::regclass AND d.deptype='e'
 LEFT JOIN pg_type t ON t.oid=d.objid LEFT JOIN pg_proc p ON p.oid=d.objid LEFT JOIN type_names pr ON pr.oid=p.prorettype
 LEFT JOIN pg_operator o ON o.oid=d.objid LEFT JOIN type_names l ON l.oid=o.oprleft LEFT JOIN type_names r ON r.oid=o.oprright LEFT JOIN type_names res ON res.oid=o.oprresult
 LEFT JOIN pg_cast c ON c.oid=d.objid LEFT JOIN type_names src ON src.oid=c.castsource LEFT JOIN type_names dst ON dst.oid=c.casttarget
 WHERE d.classid IN ('pg_type'::regclass,'pg_proc'::regclass,'pg_operator'::regclass,'pg_cast'::regclass)
 UNION ALL SELECT 'collation',n.nspname||'|'||c.collname||'|'||pg_encoding_to_char(c.collencoding)||'|'||c.collisdeterministic::text FROM pg_collation c JOIN pg_namespace n ON n.oid=c.collnamespace WHERE collencoding IN (-1,pg_char_to_encoding(current_setting('server_encoding')));`)
    .split("\n")
    .sort();
  const offline = [
    ...getCollations(t).map((c) => [
      "collation",
      c.schema,
      c.name,
      c.encoding,
      c.deterministic,
    ]),
    ...getExtensionTypes(t).map((x) => [x.extension, "T", x.name]),
    ...f.map((x) => [
      x.extension,
      "F",
      x.name,
      x.parameters.join(","),
      x.returns,
      x.volatility[0],
    ]),
    ...t.plugins.flatMap((p) => [
      ...p.operators.map((o) => [
        p.extension,
        "O",
        o.operator,
        o.left,
        o.right,
        o.result,
      ]),
      ...p.casts.map((c) => [p.extension, "A", c.from, c.to, c.context[0]]),
    ]),
  ]
    .map((x) => x.join("|"))
    .sort();
  assert.equal(offline.length, records.length);
  records.forEach((r, i) => assert.equal(offline[i], r));
  console.log(
    image,
    label,
    m.extensions.length,
    "extensions",
    getExtensionTypes(t).length,
    "types",
    f.length,
    "functions",
    m.extensions.reduce((n, p) => n + p.operators.length, 0),
    "operators",
    m.extensions.reduce((n, p) => n + p.casts.length, 0),
    "casts",
    m.collations.length,
    "collations",
  );
  return t;
}
sql("DROP EXTENSION plpgsql");
await snapshot("empty");
sql("CREATE EXTENSION plpgsql");
const initial = await snapshot("baseline");
assert.equal(getFunctions(initial, "vector_dims").length, 0);
assert.notEqual(
  validateSchema("CREATE TABLE missing(v vector(3))", initial).valid,
  true,
);
sql(
  `CREATE EXTENSION vector;CREATE EXTENSION hstore;CREATE EXTENSION citext; CREATE COLLATION public.local_c FROM "C";`,
);
const selected = await snapshot("selected");
const ddl =
  "CREATE TABLE samples(v vector(3),props hstore,tag citext, txt text COLLATE local_c,d int GENERATED ALWAYS AS (vector_dims(v)) STORED)";
sql(ddl);
assert.equal(validateSchema(ddl, selected).valid, true);
assert.throws(() =>
  validateSchema("CREATE TABLE bad(v vector(16001))", selected),
);
function compare(
  target,
  expression,
  columns = { v: "vector", props: "hstore", tag: "citext" },
) {
  const actual = sql(
    "select pg_typeof(" +
      expression +
      ") from samples right join (values(1)) as dummy(x) on true",
  );
  const result = inferExpression(expression, target, { columns });
  assert.equal(
    result.type,
    actual,
    JSON.stringify({ expression, actual, result }),
  );
}
for (const e of [
  "vector_dims(v)",
  "v <-> v",
  "v <=> v",
  "v::real[]",
  "akeys(props)",
  "props -> 'key'",
  "tag = tag",
])
  compare(selected, e);
sql("create schema private; create extension cube with schema private;");
const hidden = await snapshot("private schema");
compare(hidden, "private.cube_dim(null::private.cube)");
assert.notEqual(
  inferExpression("cube_dim(null::private.cube)", hidden).valid,
  true,
);
sql(`ALTER EXTENSION cube SET SCHEMA public;
SELECT format('CREATE EXTENSION IF NOT EXISTS %I CASCADE',name) FROM pg_available_extensions WHERE installed_version IS NULL ORDER BY name
\\gexec`);
const all = await snapshot("all");
for (const e of [
  "cube_dim(null::cube)",
  "digest(tag::text,'sha256')",
  "similarity(tag::text,'x')",
  "nlevel(null::ltree)",
  "vector_dims(v)",
])
  compare(all, e);
assert.equal(getFunctions(initial, "vector_dims").length, 0);

execFileSync("docker", ["exec", id, "sh", "-ec", installPostal]);
sql("CREATE EXTENSION ddl_postal");
const custom = await snapshot("custom");
const address =
  "CREATE TABLE addresses(code postal_code,label text GENERATED ALWAYS AS (postal_label(code)) STORED)";
sql(address);
const report = validateSchema(address, custom);
assert.equal(report.valid, true, JSON.stringify(report.diagnostics));
assert.equal(report.columns[0].extension, "ddl_postal");
compare(custom, "postal_label(null::postal_code)");
