import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "../dist/index.js";
const my = { dialect: "mysql" };
test("MySQL LIKE projects keys and preserves independent source options", () => {
  const sql =
    "CREATE TABLE src(i INT PRIMARY KEY AUTO_INCREMENT,j INT, KEY ji USING BTREE (j) COMMENT 'test', FOREIGN KEY(j) REFERENCES src(i)) ENGINE=InnoDB AUTO_INCREMENT=4 CHECKSUM=1 DELAY_KEY_WRITE=0; CREATE TEMPORARY TABLE IF NOT EXISTS dst LIKE src;";
  const text = generate(parse(sql, my), my);
  assert.match(text, /TEMPORARY TABLE IF NOT EXISTS .* LIKE/);
  const m = buildSchema(text, my);
  assert.equal(m.tables[0].options.AUTO_INCREMENT, "4");
  assert.equal(m.tables[1].options.AUTO_INCREMENT, undefined);
  assert.equal(m.relationships.length, 1);
  assert.equal(m.indexes.at(-1).mysqlBtree, true);
  assert.equal(m.indexes.at(-1).indexComment, "'test'");
  const s = "CREATE TABLE t(x INT);CREATE TABLE u LIKE t;";
  assert.match(generate(parse(s, my), my), /CREATE TABLE .* LIKE/);
  assert.throws(
    () => buildSchema(s.replace("x INT", "x INT CHECK(x>0)"), my),
    /LIKE/,
  );
  assert.throws(() => parse("CREATE TABLE t(x INT) CHECKSUM=7", my), /boolean/);
  assert.throws(
    () => parse("CREATE TABLE t(x INT, KEY k(x) COMMENT 1)", my),
    /comment/,
  );
  const i = "CREATE INDEX k ON t(x) USING BTREE COMMENT 'note';";
  assert.match(generate(parse(i, my), my), /USING BTREE COMMENT 'note'/);
});
