import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  postgresCatalogSQL,
  postgresTarget,
  validateSchema,
  checkDomainValue,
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
      "-U",
      "postgres",
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input, encoding: "utf8", stdio: "pipe", maxBuffer: 32 * 1024 * 1024 },
  ).trim();
sql(`CREATE SCHEMA east; CREATE SCHEMA west;
CREATE TYPE east.workflow AS ENUM ('started','done');
CREATE DOMAIN east.amount AS integer DEFAULT 4 NOT NULL CONSTRAINT positive CHECK(VALUE>0);
CREATE DOMAIN west.amount AS text CONSTRAINT width CHECK(length(VALUE)=3);
CREATE DOMAIN east.discount AS east.amount CONSTRAINT limited CHECK(VALUE<=10);
CREATE DOMAIN east.optional AS integer CONSTRAINT bounded CHECK(VALUE BETWEEN 0 AND 10);
CREATE TYPE east.label;
CREATE FUNCTION east.read_label(cstring) RETURNS east.label AS 'textin' LANGUAGE internal IMMUTABLE STRICT;
CREATE FUNCTION east.write_label(east.label) RETURNS cstring AS 'textout' LANGUAGE internal IMMUTABLE STRICT;
CREATE TYPE east.label(input=east.read_label,output=east.write_label,like=text,typmod_in=varchartypmodin,typmod_out=varchartypmodout);
CREATE COLLATION east.local FROM "C"; CREATE COLLATION west.local FROM "POSIX";`);
for (const schema of ["east", "west"]) {
  const ext = "ddl_" + schema;
  execFileSync("docker", [
    "exec",
    id,
    "sh",
    "-ec",
    `cd "$(pg_config --sharedir)/extension"
echo "default_version='1.0'" > ${ext}.control
cat > ${ext}--1.0.sql <<'END'
CREATE DOMAIN badge AS ${schema === "east" ? "integer CHECK(VALUE>0)" : "text CHECK(length(VALUE)=2)"};
CREATE FUNCTION badge_label(badge) RETURNS ${schema === "east" ? "integer" : "text"} LANGUAGE sql IMMUTABLE AS 'SELECT $1::${schema === "east" ? "integer" : "text"}';
END`,
  ]);
  sql("CREATE EXTENSION " + ext + " WITH SCHEMA " + schema);
}
let count = 0;
for (const path of ["east,west,public", "west,east,public"]) {
  const q = (s) => sql("SET search_path=" + path + ";" + s);
  const t = postgresTarget(JSON.parse(q(postgresCatalogSQL)));
  for (const [body, valid] of [
    ["s east.workflow DEFAULT 'started'", true],
    ["s east.workflow DEFAULT 'pending'", false],
    ["s east.workflow, x text GENERATED ALWAYS AS (s::text) STORED", false],
  ]) {
    const statement = "CREATE TEMP TABLE enum_probe(" + body + ")";
    if (valid) q(statement);
    else
      assert.throws(
        () => q(statement),
        /invalid input value for enum|not immutable/,
      );
    assert.equal(validateSchema(statement, t).valid, valid, statement);
  }
  const badges = validateSchema(
    "CREATE TABLE people(a badge,b east.badge,c west.badge)",
    t,
  );
  assert.deepEqual(
    badges.columns.map((c) => c.extension),
    ["ddl_" + path.split(",")[0], "ddl_east", "ddl_west"],
  );
  for (const expr of [
    "badge_label(null::badge)",
    "east.badge_label(null::east.badge)",
    "west.badge_label(null::west.badge)",
  ]) {
    const inferred = inferExpression(expr, t);
    assert.equal(
      inferred.type,
      q("select pg_typeof(" + expr + ")"),
      JSON.stringify(inferred),
    );
    count++;
  }
  const ddl =
    "CREATE TEMP TABLE test(a amount,b east.amount,c west.amount,d east.discount,e east.optional,f label(12),g text COLLATE local,h text COLLATE west.local)";
  const result = validateSchema(ddl, t);
  assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
  assert.equal(
    result.columns[0].domain.base,
    path.startsWith("east") ? "integer" : "text",
  );
  assert.equal(result.columns[3].domain.default, "4");
  assert.equal(
    inferExpression("x+1", t, { columns: { x: "east.discount" } }).type,
    "integer",
  );
  assert.equal(
    q(
      ddl +
        "; SELECT pg_typeof(a) FROM test RIGHT JOIN (values(1)) dummy(i) ON true",
    ),
    "amount",
  );
  for (const [i, type, values] of [
    [1, "east.amount", [null, -1, 0, 1, 2]],
    [2, "west.amount", [null, "abc", "xy", "😀ab"]],
    [3, "east.discount", [null, 0, 1, 10, 11]],
    [4, "east.optional", [null, -1, 0, 10, 11]],
  ]) {
    for (const x of values) {
      let valid = true;
      try {
        q(
          "SELECT (" +
            (typeof x === "string" ? "'" + x + "'" : String(x)) +
            ")::" +
            type,
        );
      } catch (e) {
        assert.match(e.stderr, /violates check constraint|does not allow null/);
        valid = false;
      }
      const decision = checkDomainValue(result.columns[i].domain, x);
      assert.equal(
        decision.valid,
        valid,
        JSON.stringify({ type, x, decision }),
      );
      count++;
    }
  }
  for (const modifier of [
    "",
    "(1)",
    "(10485760)",
    "(10485761)",
    "(0)",
    "(-1)",
    "(1,2)",
    "(abc)",
  ]) {
    const statement = "CREATE TEMP TABLE tmp(x east.label" + modifier + ")";
    let actual = true,
      parsed = true;
    try {
      q(statement);
    } catch {
      actual = false;
    }
    try {
      parsed = validateSchema(statement, t).valid;
    } catch {
      parsed = false;
    }
    assert.equal(parsed, actual, statement);
    count++;
  }
  const bad = "CREATE TEMP TABLE bad(n east.discount DEFAULT 12)";
  assert.equal(
    validateSchema(bad, t).expressions[0].risks.includes(
      "domain-violation:limited",
    ),
    true,
  );
  assert.throws(() => q(bad + "; INSERT INTO bad DEFAULT VALUES"), /limited/);
}
console.log(
  image,
  count,
  "domain and custom modifier comparisons passed across both search paths",
);
