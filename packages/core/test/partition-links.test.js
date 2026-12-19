import test from "node:test";
import assert from "node:assert/strict";
import { parse, generate, buildSchema } from "../dist/index.js";
test("PostgreSQL partition detach/attach round-trip respects child identity", () => {
  const t = { dialect: "postgresql" },
    base =
      "CREATE TABLE p(id INT) PARTITION BY RANGE(id);CREATE TABLE c PARTITION OF p FOR VALUES FROM (1) TO (10);";
  const move =
    "ALTER TABLE p DETACH PARTITION c;ALTER TABLE p ATTACH PARTITION c FOR VALUES FROM (1) TO (12);";
  const replay = generate(parse(move, t), t);
  assert.match(replay, /DETACH PARTITION.*\n.*ATTACH PARTITION/);
  const model = buildSchema(base + replay, t);
  assert.equal(model.tables[1].partitionOf.bound.to[0].text, "12");
  const run = (stmt) => buildSchema(base + stmt, t);
  assert.equal(
    run(
      "ALTER TABLE p DETACH PARTITION c;ALTER TABLE p ATTACH PARTITION c DEFAULT;",
    ).tables[1].partitionOf.bound.kind,
    "default",
  );
  for (const [stmt, msg] of [
    ["ALTER TABLE c DETACH PARTITION p;", "partitioned parent"],
    ["ALTER TABLE p DETACH PARTITION p;", "Not a partition"],
    ["ALTER TABLE p ATTACH PARTITION c DEFAULT;", "detached leaf"],
    ["ALTER TABLE p ATTACH PARTITION p DEFAULT;", "detached leaf"],
    [
      "CREATE TABLE a(id INT) PARTITION BY LIST(id);CREATE TABLE b PARTITION OF a DEFAULT;ALTER TABLE p ATTACH PARTITION a DEFAULT;",
      "detached leaf",
    ],
    [
      "ALTER TABLE p DETACH PARTITION c;ALTER TABLE p ATTACH PARTITION c FOR VALUES IN (1);",
      "strategy",
    ],
    ...["x INT", "id TEXT", "id INT,x INT"].map((cols) => [
      "CREATE TABLE a(" + cols + ");ALTER TABLE p ATTACH PARTITION a DEFAULT;",
      "columns",
    ]),
  ])
    assert.throws(() => run(stmt), new RegExp(msg));
  assert.throws(() => parse(move, { dialect: "mysql" }));
});
test("MySQL changes table default and column definitions together", () => {
  const mysql = { dialect: "mysql" };
  const sql =
    "ALTER TABLE t DEFAULT CHARACTER SET utf8mb4,COLLATE=utf8mb4_bin, MODIFY COLUMN msg TEXT, MODIFY COLUMN id INT;";
  const rendered = generate(parse(sql, mysql), mysql);
  assert.match(
    rendered,
    /CHARSET=utf8mb4, COLLATE=utf8mb4_bin, MODIFY COLUMN .*TEXT, MODIFY COLUMN/,
  );
  const [table] = buildSchema(
    "CREATE TABLE t(id SMALLINT,msg VARCHAR(10));" + rendered,
    mysql,
  ).tables;
  assert.equal(table.columns[1].dataType.name.toUpperCase(), "TEXT");
  assert.equal(table.options.COLLATE, "utf8mb4_bin");
});

test("partition attachment checks type modifiers, arrays and quoted type identity by column name", () => {
  const pg = { dialect: "postgresql" };
  const attach = (a, b) =>
    buildSchema(
      "CREATE TABLE p(id INT," +
        a +
        ") PARTITION BY RANGE(id);" +
        "CREATE TABLE c(" +
        b +
        ",id INT); ALTER TABLE p ATTACH PARTITION c DEFAULT;",
      pg,
    );
  assert.equal(
    attach("v INT[]", "v INT[][]").tables[1].partitionOf.bound.kind,
    "default",
  );
  for (const [a, b] of [
    ["v VARCHAR(10)", "v VARCHAR(12)"],
    ["v INT[]", "v INT"],
    ['v "Account"', 'v "account"'],
    ["v TIMESTAMP WITH TIME ZONE", "v TIMESTAMP"],
    ['v TEXT COLLATE "C"', 'v TEXT COLLATE "POSIX"'],
    ["v TEXT NOT NULL", "v TEXT"],
  ])
    assert.throws(() => attach(a, b), /partition columns/);
  assert.equal(
    attach("v TEXT NOT NULL", "v TEXT NOT NULL").tables[1].partitionOf.bound
      .kind,
    "default",
  );
});
