import test from "node:test";
import assert from "node:assert/strict";
import { parse, generate, buildSchema, validateSchema } from "../dist/index.js";

const mysql = { dialect: "mysql" };
test("KEY_BLOCK_SIZE retains explicit zero in standalone and mixed ALTERs", () => {
  const base =
    "CREATE TABLE t(id INT PRIMARY KEY,c INT) ENGINE=InnoDB KEY_BLOCK_SIZE=8;";
  for (const action of [
    "KEY_BLOCK_SIZE=0",
    "ADD INDEX i(id), key_block_size 0",
  ]) {
    const statements = parse("ALTER TABLE t " + action + ";", mysql);
    assert.equal(statements[0].options.KEY_BLOCK_SIZE, "0");
    const sql = generate(statements, mysql);
    assert.match(sql, /KEY_BLOCK_SIZE=0/);
    if (action.startsWith("ADD")) assert.match(sql, /ADD INDEX/);
    assert.equal(generate(parse(sql, mysql), mysql), sql);
    assert.equal(
      buildSchema(base + sql, mysql).getTable(["t"]).options.KEY_BLOCK_SIZE,
      "0",
    );
  }
  for (const value of ["-1", "1.5", "'0'", ""]) {
    assert.throws(
      () => parse("ALTER TABLE t KEY_BLOCK_SIZE=" + value + ";", mysql),
      /KEY_BLOCK_SIZE/,
    );
  }
});

test("CREATE TABLE comma errors identify the token and correction", () => {
  assert.throws(
    () => parse("CREATE TABLE t(\nid INT\nc INT);", mysql),
    /Missing comma before c.*Insert ',' before c at 3:1/,
  );
  assert.throws(
    () => parse("CREATE TABLE t(\nid INT,\nc INT,\n);", mysql),
    /Trailing comma ',' .*Remove the comma at 3:6/,
  );
});

test("missing separators point to table keys without rejecting inline primary keys", () => {
  for (const [body, token] of [
    ["id INT NOT NULL DEFAULT 0\nPRIMARY KEY (id)", "PRIMARY"],
    ["id INT, KEY i(id)\nKEY j(id)", "KEY"],
    ["id INT\nINDEX i(id)", "INDEX"],
  ]) {
    assert.throws(
      () => parse("CREATE TABLE t (" + body + ");", mysql),
      new RegExp(
        "Missing comma before " +
          token +
          ".*Insert ',' before " +
          token +
          " at 2:1",
      ),
    );
  }
  parse(
    "CREATE TABLE t(id INT NOT NULL DEFAULT 0 PRIMARY KEY, KEY i(id));",
    mysql,
  );
});

test("LIST partition additions round trip and extend the schema", () => {
  const sql =
    "ALTER TABLE t ADD PARTITION (PARTITION p1 VALUES IN (1), PARTITION p2 VALUES IN (2,3));";
  const rendered = generate(parse(sql, mysql), mysql);
  assert.equal(generate(parse(rendered, mysql), mysql), rendered);
  const model = buildSchema(
    "CREATE TABLE t(id INT PRIMARY KEY) PARTITION BY LIST(id) (PARTITION p0 VALUES IN (0));" +
      rendered,
    mysql,
  );
  assert.deepEqual(
    model.tables[0].partitionBy.partitions.map((p) => p.name),
    ["p0", "p1", "p2"],
  );
  assert.throws(
    () => buildSchema("CREATE TABLE t(id INT);" + rendered, mysql),
    /LIST partitioning/,
  );
});

test("ALTER TABLE accepts only recognized MySQL visibility guards in the right context", () => {
  for (const [action, version] of [
    ["ADD COLUMN hidden_value INT", 80023],
    ["MODIFY COLUMN hidden_value BIGINT", 80023],
    ["ADD INDEX ix(hidden_value)", 80000],
  ]) {
    const sql = "ALTER TABLE t " + action;
    const render = (clause) =>
      generate(parse(sql + " " + clause + ";", mysql), mysql);
    assert.equal(
      render("/*!" + version + " INVISIBLE */"),
      render("INVISIBLE"),
    );
    for (const guard of [
      "99999 INVISIBLE",
      "80023 INVISIBLE UNIQUE",
      "80000 INVISIBLE; DROP TABLE t",
      "80023 + 1",
      version === 80023 ? "80000 INVISIBLE" : "80023 INVISIBLE",
    ])
      assert.throws(() => render("/*!" + guard + " */"));
  }
});

test("SHOW CREATE check enforcement and fulltext parser guards are exact", () => {
  const sql =
    "CREATE TABLE t(id INT,body TEXT,FULLTEXT KEY ft(body) /*!50100 WITH PARSER `ngram` */,CONSTRAINT positive CHECK(id>0) /*!80016 NOT ENFORCED */);";
  const rendered = generate(parse(sql, mysql), mysql);
  assert.match(rendered, /NOT ENFORCED/);
  assert.match(rendered, /WITH PARSER `ngram`/);
  assert.throws(
    () => parse(sql.replace("NOT ENFORCED", "NOT ENFORCED UNIQUE"), mysql),
    /Unsupported executable comment/,
  );
  assert.throws(
    () => parse(sql.replace("50100", "99999"), mysql),
    /Unsupported executable comment/,
  );
});

test("standalone unique indexes must include entire partition columns", () => {
  const base =
    "CREATE TABLE t(a VARCHAR(10), b INT) PARTITION BY KEY(a) PARTITIONS 2;";
  for (const [parts, invalid] of [
    ["a,b", false],
    ["a(3),b", true],
    ["b", true],
  ]) {
    const sql = base + "CREATE UNIQUE INDEX uq ON t(" + parts + ");";
    assert.equal(
      validateSchema(sql, mysql).diagnostics.some(
        (d) => d.code === "PARTITION_UNIQUE_KEY",
      ),
      invalid,
    );
  }
});
