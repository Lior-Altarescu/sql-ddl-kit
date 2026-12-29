import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  buildSchema,
  parse,
  generate,
  parseExpression,
  SqlSyntaxError,
} from "../dist/index.js";
const my = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
const fixture = (name) =>
  readFileSync(new URL("./complex/" + name + ".sql", import.meta.url), "utf8");
test("MySQL SHA2 / LOWER / JSON path expression is preserved as a tree", () => {
  const sql = fixture("path-mysql");
  for (const input of [sql, generate(parse(sql, my), my)]) {
    const db = buildSchema(input, my);
    const [id, json, hash] = db.getTable("editions").columns;
    assert.equal(id.constraints[0].kind, "AutoIncrement");
    assert.equal(json.dataType.name, "JSON");
    assert.equal(hash.dataType.arguments[0], "64");
    const [gen] = hash.constraints;
    assert.equal(gen.storage, "virtual");
    assert.deepEqual(gen.tree.name, ["SHA2"]);
    assert.equal(gen.tree.args[1].text, "256");
    const [lower] = gen.tree.args;
    assert.deepEqual(lower.name, ["LOWER"]);
    const [extract] = lower.args;
    assert.equal(extract.operator, "->>");
    assert.deepEqual(extract.left.name, ["attributes"]);
    assert.equal(extract.right.text, "'$.format'");
    assert.equal(
      input.slice(extract.start.offset, extract.end.offset),
      gen.expression.match(/LOWER\((.*?)\)/)[1],
    );
    assert.deepEqual(db.indexes[0].name, ["idx_edition_code"]);
    assert.equal(db.indexes[0].columns[0].name, "edition_code");
  }
  assert.equal(
    buildSchema(sql + "DROP INDEX idx_edition_code ON editions;", my).indexes
      .length,
    0,
  );
});
test("SHOW CREATE TABLE character set introducers and next id", () => {
  const sql =
    "CREATE TABLE t (id int primary key auto_increment, j json, x char(64) AS (sha2(lower(json_unquote(json_extract(j,_utf8mb4'$.path'))),256)) VIRTUAL) ENGINE=InnoDB AUTO_INCREMENT=4294967297";
  const output = generate(parse(sql, my), my);
  assert.match(output, /_utf8mb4'\$\.path'/);
  assert.equal(parse(output, my)[0].options.AUTO_INCREMENT, "4294967297");
});
for (const target of [pg, my])
  for (const example of ["path", "nested"])
    test(target.dialect + " " + example + " stable SQL", () => {
      const emit = (sql) => generate(parse(sql, target), target);
      const output = emit(fixture(example + "-" + target.dialect));
      assert.equal(emit(output), output);
    });
test("JSON query parameters and operator boundaries", () => {
  assert.equal(
    parseExpression("JSON_EXTRACT(metadata, ?)", my).args[1].kind,
    "Parameter",
  );
  assert.equal(
    parseExpression("metadata #>> $1::text[]", pg).right.operand.kind,
    "Parameter",
  );
  assert.equal(parseExpression("metadata ? 'key'", pg).operator, "?");
  assert.equal(
    parseExpression("metadata['a'][0] ->> 'b'", pg).left.index.text,
    "0",
  );
  for (const op of ["@>", "<@", "?|", "?&", "@?", "@@", "#-", "#>", "#>>"]) {
    assert.equal(parseExpression("x " + op + " 'a'", pg).operator, op);
  }
  for (const [target, param] of [
    [pg, "$1"],
    [my, "?"],
  ])
    assert.throws(
      () => parse("CREATE TABLE t (j JSON DEFAULT " + param + ")", target),
      SqlSyntaxError,
    );
});
test("pgvector recognition is local to extension context", () => {
  const sql =
    "CREATE TABLE t (v vector(3), h halfvec(3), s sparsevec(3)); CREATE INDEX ON t USING hnsw (v vector_cosine_ops) WITH (m=16,ef_construction=64);";
  const ddl = "CREATE EXTENSION IF NOT EXISTS vector;" + sql;
  const db = buildSchema(ddl, pg);
  assert.deepEqual(db.extensions, ["vector"]);
  assert.deepEqual(
    db.getTable("t").columns.map((c) => c.dataType.extension),
    ["vector", "vector", "vector"],
  );
  assert.deepEqual(db.indexes[0].columns[0].operatorClass, [
    "vector_cosine_ops",
  ]);
  assert.equal(db.indexes[0].options[1].value, "64");
  assert.equal(parse(sql, pg)[0].columns[0].dataType.extension, undefined);
  assert.equal(
    parse(sql, { ...pg, extensions: ["vector"] })[0].columns[0].dataType
      .extension,
    "vector",
  );
  for (const t of [
    "vector(0)",
    "vector(16001)",
    "halfvec(16001)",
    "sparsevec(1000000001)",
    "vector(1,2)",
  ])
    assert.throws(
      () =>
        parse("CREATE TABLE x(v " + t + ")", { ...pg, extensions: ["vector"] }),
      SqlSyntaxError,
    );
  for (const op of ["<->", "<=>", "<#>", "<+>", "<~>", "<%>"])
    assert.equal(parseExpression("v " + op + " $1", pg).operator, op);
  assert.throws(() => parse(ddl, my), SqlSyntaxError);
});
test("MySQL nested array SHA, integer cast and composite functional index", () => {
  const sql = fixture("deep-mysql");
  const model = buildSchema(generate(parse(sql, my), my), my);
  assert.equal(model.indexes[0].columns[1].expression.kind, "Group");
  assert.equal(model.indexes[0].columns[1].order, "DESC");
  assert.equal(
    model.tables[0].columns[3].constraints[0].tree.dataType.name,
    "UNSIGNED",
  );
});
