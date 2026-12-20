import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const [id, image, mode, html] = process.argv.slice(2);
const [engine, version] = image.split(":");
const run = (args, input) =>
  execFileSync("docker", ["exec", "-i", id, ...args], {
    input,
    encoding: "utf8",
    maxBuffer: 32e6,
  }).trim();
const file = fileURLToPath(
  new URL(
    "../../src/semantic/" + image.replace(":", "-") + ".ts",
    import.meta.url,
  ),
);
function postgres() {
  const psql = ["psql", "-U", "postgres", "-XqAt", "-v", "ON_ERROR_STOP=1"];
  // Only run on a fresh, isolated fixture server.
  const text = run(
    psql,
    `SELECT format('CREATE EXTENSION IF NOT EXISTS %I CASCADE',name) FROM pg_available_extensions WHERE installed_version IS NULL ORDER BY name
\\gexec
SELECT concat_ws('|',p.proname,p.prokind,p.provolatile,p.proretset::int,p.pronargdefaults,
 coalesce(format_type(nullif(p.provariadic,0),null),''),
 format_type(p.prorettype,null),coalesce(e.extname,''),
 array_to_string(ARRAY(SELECT format_type(a,null) FROM unnest(p.proargtypes) a),';'))
FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
LEFT JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e'
LEFT JOIN pg_extension e ON d.refobjid=e.oid
WHERE n.nspname='pg_catalog' OR e.oid IS NOT NULL;`,
  );
  const casts = run(
    psql,
    "SELECT '@cast|'||format_type(castsource,null)||'|'||format_type(casttarget,null) FROM pg_cast WHERE castcontext='i';",
  );
  return (text + "\n" + casts).split("\n").sort().join("\n");
}
function mysql() {
  const client = ["mysql", "-uroot", "-NBr", "ddl_test"];
  const list = new URL("./names-" + version + ".txt", import.meta.url);
  const page = html
    ? readFileSync(html, "utf8")
    : mode !== "write"
      ? ""
      : execFileSync(
          "curl",
          [
            "-fsSL",
            "https://dev.mysql.com/doc/refman/" +
              version +
              "/en/built-in-function-reference.html",
          ],
          { encoding: "utf8" },
        );
  if (page && !page.includes("MySQL " + version + " Reference Manual"))
    throw Error("Wrong manual version");
  const names = new Set([
    "LAST_DAY",
    "SHA",
    "SHA1",
    "MD5",
    "JSON_VALUE",
    "POSITION",
    "EXTRACT",
  ]);
  for (const [, row] of page.matchAll(/<th scope="row">([\s\S]*?)<\/th>/g)) {
    for (const [, name] of row.replace(/<[^>]+>/g, "").matchAll(/\b(\w+)\(\)/g))
      names.add(name.toUpperCase());
  }
  for (const n of ["IN", "OF"]) names.delete(n);
  if (page) writeFileSync(list, [...names].sort().join("\n") + "\n");
  else
    for (const n of readFileSync(list, "utf8").trim().split("\n")) names.add(n);
  const help = run(
    client,
    "SELECT t.name FROM mysql.help_topic t JOIN mysql.help_category c USING(help_category_id) WHERE t.name REGEXP '^[a-zA-Z_][a-zA-Z_0-9]*$' AND t.description LIKE CONCAT('Syntax:',CHAR(10),t.name,'(%') AND c.name NOT IN ('Internal Functions','Data Types','Enterprise Encryption Functions','Loadable Functions')",
  );
  for (const name of help.split("\n")) if (name) names.add(name.toUpperCase());
  names.delete("EXISTS");
  if (names.size < 390) throw Error("Incomplete MySQL manual");
  const samples = {
    JSON_DUALITY_OBJECT: "'x':x",
    EXTRACT: "YEAR FROM x",
    POSITION: "'a' IN x",
    JSON_VALUE: "j,'$.x'",
    JSON_SCHEMA_VALID: "'{}', j",
    JSON_SCHEMA_VALIDATION_REPORT: "'{}', j",
    JSON_SEARCH: "j,'one','x',NULL",
    CAST: "x AS CHAR",
    CONVERT: "x, CHAR",
    DATE_ADD: "x,INTERVAL 1 DAY",
    DATE_SUB: "x,INTERVAL 1 DAY",
    GET_FORMAT: "DATE,'USA'",
    TIMESTAMPADD: "DAY,1,x",
    TIMESTAMPDIFF: "DAY,x,x",
    VECTOR_DIM: "STRING_TO_VECTOR(s)",
    VECTOR_TO_STRING: "STRING_TO_VECTOR(s)",
    STRING_TO_VECTOR: "s",
    ST_ASGEOJSON: "g",
    ST_GEOMFROMGEOJSON: "j",
    ST_LATFROMGEOHASH: "s",
    ST_LONGFROMGEOHASH: "s",
    ST_POINTFROMGEOHASH: "s,0",
    LINESTRING: "POINT(x,x),POINT(x,x)",
    MULTILINESTRING: "g",
    MULTIPOINT: "POINT(x,x)",
    MULTIPOLYGON: "g",
    POLYGON: "g",
    EXTRACTVALUE: "s,'/x'",
    NAME_CONST: "'a',1",
  };
  const lines = [],
    probes = [];
  const cols =
    "x INT, s VARCHAR(40), j JSON, g GEOMETRY" +
    (version === "8.4" ? "" : ", v VECTOR(3)");
  for (const name of [...names].sort()) {
    for (let i = 0; i <= 9; i++) {
      const sample = samples[name];
      const args =
        sample &&
        (["EXTRACT", "CAST"].includes(name)
          ? 1
          : ["POSITION", "LINESTRING"].includes(name)
            ? 2
            : sample.split(",").length) === i
          ? sample
          : Array(i).fill("x").join(",");
      lines.push(
        "CREATE TEMPORARY TABLE probe(" +
          cols +
          ",y TEXT GENERATED ALWAYS AS (" +
          name +
          "(" +
          args +
          ")) STORED);",
        "DROP TEMPORARY TABLE IF EXISTS probe;",
      );
      probes.push([name, i]);
    }
  }
  const r = spawnSync("docker", ["exec", "-i", id, ...client, "--force"], {
    input: lines.join("\n"),
    encoding: "utf8",
    maxBuffer: 32e6,
  });
  if (r.status !== 0) throw Error(r.stderr.slice(-300));
  const errors = new Map();
  for (const line of r.stderr.trim().split("\n")) {
    const m = /^ERROR (\d+) .*?at line (\d+):/.exec(line);
    if (!m || Number(m[2]) % 2 === 0) throw Error(line);
    errors.set((Number(m[2]) - 1) / 2, m[1]);
  }
  const rows = new Map();
  for (const [i, [name]] of probes.entries()) {
    if (!rows.has(name)) rows.set(name, []);
    rows.get(name).push(errors.get(i) ?? "0");
  }
  // Inspect the inferred output of a representative call without running it.
  const views = [];
  for (const [name, codes] of rows) {
    const n = codes.indexOf("0");
    if (n < 0) continue;
    const args = samples[name] ?? Array(n).fill("x").join(",");
    views.push(
      "CREATE VIEW reg_" +
        name +
        " AS SELECT " +
        name +
        "(" +
        args +
        ") AS result FROM reg_inputs;",
    );
  }
  const viewSql = [
    "CREATE TABLE reg_inputs(" + cols + ");",
    ...views,
    "SELECT upper(substr(table_name,5)),data_type FROM information_schema.columns WHERE table_schema=database() AND column_name='result' AND left(table_name,4)='reg_';",
    ...views.map((v) => "DROP VIEW IF EXISTS " + v.split(" ")[2] + ";"),
    "DROP TABLE reg_inputs;",
  ];
  const meta = spawnSync("docker", ["exec", "-i", id, ...client, "--force"], {
    input: viewSql.join("\n"),
    encoding: "utf8",
    maxBuffer: 32e6,
  });
  if (meta.status !== 0 || !meta.stdout) throw Error(meta.stderr.slice(-500));
  const types = new Map(
    meta.stdout
      .trim()
      .split("\n")
      .map((l) => l.split("\t")),
  );
  return [...rows]
    .map(
      ([name, codes]) =>
        name + "|" + codes.join(",") + "|" + (types.get(name) ?? ""),
    )
    .join("\n");
}
const data = engine === "postgres" ? postgres() : mysql();
const source =
  "// Generated by test/semantic/catalog.js from " +
  image +
  "\nconst rows: string = " +
  JSON.stringify(data) +
  ";\nexport default rows;\n";
if (mode === "write") writeFileSync(file, source);
else if (readFileSync(file, "utf8") !== source)
  throw Error("Function registry drift on " + image);
console.log(
  image,
  data.split("\n").filter((line) => !line.startsWith("@cast|")).length,
  "catalog entries",
);

if (mode !== "write" && engine === "mysql") {
  const { compareMySQL } = await import("./mysql.js");
  console.log(
    image,
    compareMySQL(data, { dialect: "mysql", version }),
    "function name/arity decisions matched",
  );
}
