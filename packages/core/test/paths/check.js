import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  buildSchema,
  parseExpression,
  parse,
  generate,
} from "../../dist/index.js";
const [id, image] = process.argv.slice(2),
  pg = image.startsWith("postgres:"),
  dialect = pg ? "postgresql" : "mysql",
  target = { dialect, version: image.split(":")[1] };
function sql(input) {
  const client = pg
    ? ["psql", "-U", "postgres", "-XqAt", "-v", "ON_ERROR_STOP=1"]
    : ["mysql", "-uroot", "-NBr", "ddl_test"];
  return execFileSync("docker", ["exec", "-i", id, ...client], {
    input,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}
const ddl = readFileSync("complex/path-" + dialect + ".sql", "utf8");
const g = buildSchema(ddl, target).dependencyGraph;
const chain = g.dependentsOf(g.column("editions", "attributes").id);
assert.deepEqual(
  chain.map((n) => n.name),
  [
    ...(pg
      ? ["format", "lower", "digest", "encode"]
      : ["$.format", "LOWER", "SHA2"]),
    "edition_code",
    "idx_edition_code",
  ],
);
assert.equal(chain[0].path.segments[1].name, "format");
sql(ddl);
const index = sql(
  pg
    ? `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indexrelid='idx_edition_code'::regclass;`
    : `SELECT column_name FROM information_schema.statistics WHERE table_schema=database() AND table_name='editions' AND index_name='idx_edition_code';`,
);
assert.equal(index, chain.at(-2).name);
if (!pg) {
  // MySQL rewrites ->> into JSON_UNQUOTE(JSON_EXTRACT(...)) in SHOW CREATE.
  const dump = sql("SHOW CREATE TABLE editions")
    .split("\t")
    .slice(1)
    .join("\t");
  const [table] = parse(dump, target);
  const graph = buildSchema(dump, target).dependencyGraph;
  assert.deepEqual(
    graph
      .dependentsOf(graph.column("editions", "attributes").id)
      .map((n) => n.name.toLowerCase()),
    [
      "$.format",
      "json_extract",
      "json_unquote",
      "lower",
      "sha2",
      "edition_code",
      "idx_edition_code",
    ],
  );
  table.name = ["editions_replay"];
  sql(generate([table], target));
  sql('INSERT INTO editions_replay(attributes) VALUES (\'{"format":"A/B"}\')');
  assert.equal(
    sql("SELECT edition_code FROM editions_replay"),
    createHash("sha256").update("a/b").digest("hex"),
  );
  sql("DROP TABLE editions_replay");
}
const doc = { format: "A/B", files: [{ "a.b": "first" }, { "a.b": "second" }] };
sql(`INSERT INTO editions(attributes) VALUES ('${JSON.stringify(doc)}');`);
const cases = pg
  ? [
      ["attributes -> 'files' -> 0 ->> 'a.b'", "first"],
      ["attributes #>> '{files,0,a.b}'", "first"],
      ["attributes #>> ARRAY['files','1','a.b']::text[]", "second"],
      ["jsonb_extract_path_text(attributes,'files','0','a.b')", "first"],
      [
        "jsonb_path_query_first(attributes, '$.files[last].\"a.b\"')",
        '"second"',
      ],
      ["attributes['files'][0]['a.b']", '"first"'],
    ]
  : [
      ["attributes ->> '$.files[0].\"a.b\"'", "first"],
      ["JSON_EXTRACT(attributes,'$.files[last].\"a.b\"')", '"second"'],
      ["JSON_EXTRACT(attributes,'$.files[*].\"a.b\"')", '["first", "second"]'],
    ];
// Interpret just the fixture steps independently, using the parser's actual segments.
function readSteps(tree) {
  const source = tree.left ?? tree.operand;
  let values = source?.jsonPaths ? readSteps(source) : [doc];
  for (const step of tree.jsonPaths[0].segments.slice(1)) {
    switch (step.kind) {
      case "Property":
        values = values.map((x) => x[step.name]);
        break;
      case "KeyOrIndex":
        values = values.map((x) => x[step.value]);
        break;
      case "ArrayIndex":
        values = values.map((x) => x.at(step.index));
        break;
      case "FromEnd":
        values = values.map((x) => x.at(-1 - step.offset));
        break;
      case "Wildcard":
        values = values.flat();
        break;
      default:
        assert.fail(step.kind);
    }
  }
  return values;
}
for (const [expr, expected] of cases) {
  const tree = parseExpression(expr, target);
  assert.ok(tree.jsonPaths?.length, expr);
  const actual = sql("SELECT " + expr + " FROM editions;");
  assert.equal(actual, expected, expr);
  const parsed = readSteps(tree);
  assert.deepEqual(
    parsed,
    actual.startsWith("[")
      ? JSON.parse(actual)
      : [actual.startsWith('"') ? JSON.parse(actual) : actual],
    expr,
  );
}
if (pg)
  assert.equal(
    sql(`SELECT '{"files":{"0":{"a.b":"key"}}}'::jsonb #>> '{files,0,a.b}';`),
    "key",
  );
function check(value) {
  const expected = createHash("sha256")
    .update(value.toLowerCase())
    .digest("hex");
  assert.equal(sql("SELECT edition_code FROM editions;"), expected);
}
check(doc.format);
for (const [field, value] of [
  ["other", "unchanged"],
  ["format", "NEW"],
]) {
  sql(
    "UPDATE editions SET attributes=" +
      (pg
        ? `jsonb_set(attributes,'{${field}}','"${value}"')`
        : `JSON_SET(attributes,'$.${field}','${value}')`) +
      ";",
  );
  check(field === "format" ? value : doc.format);
}
assert.throws(
  () => sql("ALTER TABLE editions DROP COLUMN attributes;"),
  (err) => /edition_code|generated column/i.test(err.stderr),
);
sql("ALTER TABLE editions DROP COLUMN edition_code;");
assert.equal(
  sql(
    pg
      ? "SELECT count(*) FROM pg_indexes WHERE indexname='idx_edition_code';"
      : "SELECT count(*) FROM information_schema.statistics WHERE table_schema=database() AND table_name='editions' AND index_name='idx_edition_code';",
  ),
  "0",
);
console.log(
  "Passed",
  image,
  cases.length,
  "nested expressions, hash updates, blocked source drop and index removal",
);
const nested = pg
  ? `metadata #>> '{files,0,a.b}'`
  : `JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.files[0]."a.b"'))`;
const extra = `CREATE TABLE nested_rows(metadata ${pg ? "jsonb" : "JSON"}, extracted VARCHAR(80) GENERATED ALWAYS AS (${nested}) STORED);
CREATE INDEX by_extracted ON nested_rows(extracted);`;
const graph = buildSchema(extra, target).dependencyGraph;
const downstream = graph.dependentsOf(
  graph.column("nested_rows", "metadata").id,
);
assert.deepEqual(
  downstream.slice(-2).map((n) => n.name),
  ["extracted", "by_extracted"],
);
const selected = readSteps({ jsonPaths: [downstream[0].path] });
assert.deepEqual(selected, ["first"]);
assert.equal(
  sql(
    extra +
      `INSERT INTO nested_rows(metadata) VALUES ('${JSON.stringify(doc)}'); SELECT extracted FROM nested_rows;`,
  ),
  selected[0],
);
console.log("Verified nested generated column and graph on", image);
import { advanced, functions } from "./advanced.js";
advanced(sql, target, image);
await functions(sql, target, image);

import { pathSyntax } from "./syntax.js";
const { valid, invalid } = pathSyntax(pg);
const probe = (raw) =>
  sql(
    pg ? `SELECT '${raw}'::jsonpath;` : `SELECT JSON_EXTRACT('{}','${raw}');`,
  );
for (const raw of valid) assert.doesNotThrow(() => probe(raw), raw);
for (const raw of invalid)
  assert.throws(
    () => probe(raw),
    (e) =>
      pg
        ? /jsonpath|root expressions|array subscripts/.test(e.stderr)
        : /ERROR 3143/.test(e.stderr),
    raw,
  );
console.log(
  "Verified",
  valid.length + invalid.length,
  "JSON path syntax cases on",
  image,
);
