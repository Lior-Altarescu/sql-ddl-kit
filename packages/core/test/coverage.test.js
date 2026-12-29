import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parse,
  parseExpression,
  generate,
  buildSchema,
  SqlSyntaxError,
} from "../dist/index.js";
import { casesFor } from "./types.js";
import { migration, objects } from "./migrations.js";
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
for (const target of [
  { ...my, version: "8.4" },
  { ...my, version: "9.7" },
  { ...my, version: "26.7" },
  { ...my, version: "26.10" },
  { ...pg, version: "18" },
  { ...pg, version: "19" },
]) {
  const { valid, invalid } = casesFor(target);
  const title = target.dialect + " " + target.version;
  test(title + " type span and round trip", () => {
    for (const t of valid) {
      const sql = "CREATE TABLE t (v " + t + ");";
      const ast = parse(sql, target),
        type = ast[0].columns[0].dataType;
      assert.equal(sql.slice(type.start.offset, type.end.offset), t);
      assert.equal(type.builtIn, true, t);
      const output = generate(ast, target);
      assert.equal(generate(parse(output, target), target), output, t);
    }
  });
  test(title + " invalid type declarations", () => {
    for (const t of invalid)
      assert.throws(
        () => parse("CREATE TABLE t (v " + t + ")", target),
        SqlSyntaxError,
        t,
      );
  });
  test(title + " migration replay and SQL round trip", () => {
    const sql = migration(target),
      output = generate(parse(sql, target), target);
    assert.equal(generate(parse(output, target), target), output);
    for (const source of [sql, output]) {
      const db = buildSchema(source, target);
      assert.deepEqual(
        db.getTable("renamed_entities").columns.map((c) => c.name),
        ["id", "category_id", "royalty", "email"],
      );
      assert.equal(db.getTable("entities"), undefined);
      assert.equal(db.indexes[0].columns[0].name, "category_id");
      assert.equal(db.relationships[0].columns[0], "category_id");
      assert.equal(
        db.implicitIndexes.length,
        target.dialect === "mysql" ? 1 : 0,
      );
    }
  });
}
test("custom PostgreSQL types, typmods and dimensions", () => {
  const [t] = parse(
    'CREATE TABLE t (a "app"."Mood"[], b geometry(Point,4326), c interval hour to second(4), d int[4][2])',
    pg,
  );
  assert.equal(t.columns[0].dataType.name, '"app"."Mood"');
  assert.deepEqual(t.columns[1].dataType.arguments, ["Point", "4326"]);
  assert.deepEqual(t.columns[2].dataType.modifiers, ["hour to second"]);
  assert.deepEqual(t.columns[3].dataType.dimensions, ["4", "2"]);
});
test("expression precedence and casts", () => {
  const e = parseExpression(
    "x > 3 + y * 2 AND price::numeric(5,2) BETWEEN 0 AND 10",
    pg,
  );
  assert.equal(e.operator, "AND");
  assert.equal(e.left.right.right.operator, "*");
  assert.equal(e.right.left.kind, "Cast");
  assert.equal(e.right.operator, "BETWEEN");
});
test("reject malformed expressions", () => {
  for (const text of [
    "a +",
    "1 2",
    "f(,)",
    "x AND OR y",
    "x BETWEEN 1",
    "x IN ()",
    "(".repeat(300) + "0" + ")".repeat(300),
  ])
    assert.throws(() => parseExpression(text, pg), SqlSyntaxError);
});
test("namespaces, enums, renames and indexes", () => {
  for (const [target, sql] of [
    [
      pg,
      "CREATE SCHEMA app; CREATE TYPE app.mood AS ENUM ('a','b'); CREATE TABLE app.t (m app.mood); CREATE INDEX idx ON app.t(m); DROP INDEX app.idx; DROP TABLE app.t; DROP TYPE app.mood; DROP SCHEMA app;",
    ],
    [
      my,
      "CREATE DATABASE example; CREATE TABLE t (v INT); RENAME TABLE t TO u; CREATE INDEX idx ON u(v); DROP INDEX idx ON u; DROP TABLE u; DROP DATABASE example;",
    ],
  ]) {
    const output = generate(parse(sql, target), target);
    assert.equal(generate(parse(output, target), target), output);
  }
});
test("schema rejects missing objects and duplicates", () => {
  for (const sql of [
    "CREATE TABLE t (i int,i int)",
    "ALTER TABLE missing ADD a INT",
    "CREATE TABLE t (i int); ALTER TABLE t DROP COLUMN j",
  ])
    assert.throws(() => buildSchema(sql, pg));
});
test("PostgreSQL 19 catalog names remain available as user types in 18", () => {
  for (const version of ["18", "19"]) {
    const [t] = parse("CREATE TABLE t (a oid8, b regdatabase, c app.oid8)", {
      ...pg,
      version,
    });
    assert.deepEqual(
      t.columns.map((c) => c.dataType.builtIn),
      [version === "19", version === "19", false],
    );
  }
});
test("dialect-specific validation of repeated column attributes", () => {
  for (const clause of [
    "NOT NULL NULL",
    "DEFAULT 1 DEFAULT 2",
    "PRIMARY KEY PRIMARY KEY",
  ]) {
    const sql = "CREATE TABLE t (v INT " + clause + ")";
    assert.throws(() => parse(sql, pg), SqlSyntaxError);
    assert.doesNotThrow(() => parse(sql, my));
  }
});
test("renames propagate through expressions and relationships", () => {
  const sql =
    "CREATE TABLE a (id int primary key, CHECK (id > 0)); CREATE TABLE b (v int REFERENCES a(id)); ALTER TABLE a RENAME COLUMN id TO k; ALTER TABLE a RENAME TO c;";
  const db = buildSchema(sql, pg);
  assert.deepEqual(db.relationships[0].references, ["k"]);
  assert.deepEqual(db.relationships[0].table, ["c"]);
  assert.match(generate(db.tables, pg), /CHECK \("k" > 0\)/);
});
test("deterministic mutations give syntax errors or stable regenerated SQL", () => {
  let seed = 541;
  function next(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  }
  const mutations = [
    "'",
    '"',
    ")",
    "(",
    "]",
    "[",
    ";",
    "/*",
    "--",
    ".",
    ",",
    "+",
    " ",
    "",
    "x",
    "0",
  ];
  for (const target of [my, pg]) {
    const base = migration(target);
    for (let i = 0; i < 1500; i++) {
      const offset = next(base.length);
      const sql =
        base.slice(0, offset) +
        mutations[next(mutations.length)] +
        base.slice(offset + next(3));
      let ast;
      try {
        ast = parse(sql, target);
      } catch (e) {
        assert.ok(e instanceof SqlSyntaxError, String(e));
        assert.ok(e.position.offset >= 0 && e.position.offset <= sql.length);
        continue;
      }
      const out = generate(ast, target);
      assert.equal(generate(parse(out, target), target), out);
    }
  }
});
test("schema tracks domains, sequences, enum types and views", () => {
  for (const target of [pg, my]) {
    const sql = objects(target);
    const model = buildSchema(sql.split("DROP VIEW")[0], target);
    assert.deepEqual(model.views[0].from, ["state_a"]);
    if (target === pg) {
      assert.equal(model.types.length, 1);
      assert.equal(model.domains[0].constraints[1].kind, "Check");
      assert.equal(model.sequences[0].options.length, 4);
    }
    const emitted = generate(parse(sql, target), target);
    const after = buildSchema(emitted, target);
    for (const name of ["views", "tables", "types", "domains", "sequences"])
      assert.equal(after[name].length, 0);
  }
});
test("quoted user column stays distinct from the SQL user keyword", () => {
  const sql = 'CREATE TABLE t ("user" text CHECK ("user" IS NOT NULL))';
  assert.match(generate(parse(sql, pg), pg), /CHECK \("user" IS NOT NULL\)/);
});
test("expression indexes retain their method and follow column renames", () => {
  const sql =
    "CREATE TABLE recs (content text); CREATE INDEX search ON recs USING gin(to_tsvector('english'::regconfig, content)); ALTER TABLE recs RENAME COLUMN content TO body;";
  const model = buildSchema(sql, pg);
  const [index] = model.indexes;
  assert.equal(index.method, "gin");
  assert.equal(index.columns[0].expression.kind, "Call");
  const out = generate([index], pg);
  assert.match(out, /"body"/);
  assert.equal(parse(out, pg)[0].method, "gin");
  assert.throws(() => parse(sql, my), SqlSyntaxError);
});
test("MySQL full-text and unnamed inline indexes survive replay", () => {
  const sql =
    "CREATE TABLE recs (title VARCHAR(20), content VARCHAR(80), KEY (title), KEY (title, content)); CREATE FULLTEXT INDEX search ON recs (content);";
  const model = buildSchema(sql, my);
  assert.deepEqual(
    model.tables[0].constraints.map((c) => c.indexName),
    ["title", "title_2"],
  );
  assert.equal(model.indexes[0].fulltext, true);
  assert.equal(parse(generate(model.indexes, my), my)[0].fulltext, true);
  assert.throws(
    () => parse("CREATE FULLTEXT INDEX search ON recs (content)", pg),
    SqlSyntaxError,
  );
});

test("dropping a PostgreSQL column removes dependent expression and partial indexes", () => {
  const sql = `CREATE TABLE recs (id int, title text);
 CREATE INDEX search ON recs USING gin(to_tsvector('english', title));
 CREATE INDEX live ON recs (id) WHERE title IS NOT NULL;
 CREATE INDEX kept ON recs (id);
 ALTER TABLE recs DROP COLUMN title;`;
  assert.deepEqual(
    buildSchema(sql, pg).indexes.map((i) => i.name),
    [["kept"]],
  );
});
