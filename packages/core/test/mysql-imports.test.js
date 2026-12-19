import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "sql-ddl-kit";

const target = { dialect: "mysql", version: "9.7" };
test("MySQL table storage, binary defaults and interval literals round-trip", () => {
  const source = `CREATE TABLE docs(
    id INT PRIMARY KEY,
    raw VARBINARY(20) DEFAULT 0xabc,
    ok BIT(1) DEFAULT b'1',
    other BINARY(1) DEFAULT X'01',
    expiry DATE DEFAULT (CURRENT_DATE + INTERVAL 1 MONTH)
  ) TABLESPACE innodb_file_per_table AUTOEXTEND_SIZE=16M COMPRESSION='zlib'`;
  const sql = generate(parse(source, target), target);
  assert.equal(generate(parse(sql, target), target), sql);
  for (const text of [
    "0xabc",
    "b'1'",
    "X'01'",
    "INTERVAL 1 MONTH",
    "16M",
    "COMPRESSION='zlib'",
  ])
    assert.ok(sql.includes(text));
  assert.equal(
    buildSchema("CREATE TABLE s(i INT) AUTOEXTEND_SIZE=4194304", target)
      .tables[0].options.AUTOEXTEND_SIZE,
    "4194304",
  );
  for (const suffix of ["", "oops", "-1"])
    assert.throws(
      () => parse("CREATE TABLE s(i INT) AUTOEXTEND_SIZE=" + suffix, target),
      /autoextend/,
    );
  for (const suffix of ["INTERVAL 1", "INTERVAL 1 nonsense"])
    assert.throws(() =>
      parse("CREATE TABLE s(i DATE DEFAULT (" + suffix + "))", target),
    );
});
test("MySQL inline and standalone indexes retain method attributes and visibility", () => {
  const source = `CREATE TABLE docs(
    title TEXT, id INT, place POINT NOT NULL /*!80003 SRID 4326 */,
    FULLTEXT KEY ft(title) WITH PARSER ngram,
    SPATIAL INDEX geo(place),
    KEY expr((id+1)) INVISIBLE
  ); CREATE FULLTEXT INDEX ft2 ON docs(title) WITH PARSER ngram;
  CREATE INDEX by_id ON docs(id) INVISIBLE;`;
  const sql = generate(parse(source, target), target);
  assert.equal(generate(parse(sql, target), target), sql);
  const model = buildSchema(sql, target);
  assert.deepEqual(model.tables[0].columns[2].dataType.modifiers, [
    "SRID 4326",
  ]);
  const find = (name) => model.indexes.find((i) => i.name[0] === name);
  for (const key of ["ft", "ft2"]) {
    assert.equal(find(key).fulltext, true);
    assert.equal(find(key).parser, "ngram");
  }
  assert.equal(find("geo").spatial, true);
  for (const key of ["expr", "by_id"]) assert.equal(find(key).invisible, true);
  assert.throws(() => parse("CREATE TABLE t(id POINT NOT NULL SRID)", target));
  assert.throws(() =>
    parse("CREATE TABLE t(id POINT /*!80003 SRID 2; DROP TABLE t */)", target),
  );
});
