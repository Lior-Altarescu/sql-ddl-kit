import test from "node:test";
import assert from "node:assert/strict";
import { parse, generate, buildSchema, validateSchema } from "../dist/index.js";
import { postgresMigration, mysqlMigration } from "./migrations-advanced.js";
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
function replay(sql, target = pg) {
  const out = generate(parse(sql, target), target);
  assert.equal(generate(parse(out, target), target), out);
  return buildSchema(out, target);
}
test("MySQL CHANGE, MODIFY, ADD, DROP, index operations preserve order and composite index survivors", () => {
  const m = replay(mysqlMigration, my);
  assert.deepEqual(
    m.getTable("changes").columns.map((c) => c.name),
    ["cents", "iso", "id"],
  );
  assert.deepEqual(
    m.indexes.map((i) => [i.name[0], i.columns.map((c) => c.name)]),
    [
      ["by_code", ["iso"]],
      ["changes_amount", ["cents"]],
    ],
  );
  assert.equal(m.relationships.length, 0);
  const m2 = replay(
    "CREATE TABLE t(a int primary key,b int, key ux(b));CREATE INDEX xy ON t(a,b); ALTER TABLE t MODIFY a bigint, DROP KEY ux, DROP b; ALTER TABLE t DROP INDEX xy",
    my,
  );
  assert.equal(m2.indexes.length, 0);
  assert.equal(m2.tables[0].columns[0].constraints[0].kind, "PrimaryKey");
});
test("PostgreSQL schema moves, validated keys, inherited column changes, generated and identity removal", () => {
  const m = replay(postgresMigration);
  assert.deepEqual(
    m.relationships.map((r) => [r.name, r.table, r.references, r.notValid]),
    [
      [
        "child_ref",
        ["migration_dst", "moved_nodes"],
        ["changes_key"],
        undefined,
      ],
    ],
  );
  assert.deepEqual(m.getTable("active_nodes").partitionOf.parent, [
    "migration_src",
    "renamed_nodes",
  ]);
  assert.deepEqual(
    m.getTable("active_nodes").columns.map((c) => c.name),
    ["id", "units", "comment"],
  );
  assert.equal(m.views.length, 0);
  assert.deepEqual(
    m.indexes.map((i) => i.table),
    [["migration_dst", "moved_nodes"]],
  );
  const g = m.dependencyGraph;
  const parent = g.column(["migration_src", "renamed_nodes"], "id");
  assert.deepEqual(
    g
      .dependentsOf(parent.id)
      .map((c) => c.kind)
      .sort(),
    ["Column", "PartitionKey"],
  );
});
test("search path lookup, scoped PG DROP INDEX and cascading DROP SCHEMA", () => {
  const sql = `CREATE SCHEMA a;CREATE SCHEMA b;SET search_path TO a,b;
 CREATE TABLE t(id int primary key);CREATE INDEX ix ON t(id);
 CREATE TYPE status AS ENUM('new');CREATE DOMAIN price AS int;CREATE SEQUENCE seq;
 CREATE TABLE b.t(id int primary key);
 CREATE INDEX ix ON b.t(id);CREATE TABLE b.c(tid int references t);
 CREATE VIEW b.v AS SELECT * FROM t;CREATE VIEW b.vv AS SELECT id FROM b.v;
 DROP INDEX b.ix;SET search_path = b, a;ALTER TABLE t ADD note text;`;
  const m = replay(sql);
  assert.deepEqual(m.getTable("t").name, ["b", "t"]);
  assert.deepEqual(
    m.indexes.map((i) => i.table),
    [["a", "t"]],
  );
  const g = m.dependencyGraph;
  assert.deepEqual(
    g
      .dependentsOf(g.column(["a", "t"], "id").id)
      .map((n) => n.kind)
      .sort(),
    ["ForeignKey", "Index", "PrimaryKey", "View", "View"],
  );
  assert.throws(
    () => buildSchema(sql + "DROP SCHEMA a RESTRICT", pg),
    /not empty/,
  );
  const dropped = replay(sql + "DROP SCHEMA a CASCADE");
  for (const name of [
    "domains",
    "sequences",
    "types",
    "views",
    "indexes",
    "relationships",
  ])
    assert.deepEqual(dropped[name], []);
  assert.deepEqual(dropped.namespaces, ["b"]);
  assert.deepEqual(
    replay("CREATE DATABASE db; CREATE TABLE db.t(x int); DROP DATABASE db", my)
      .tables,
    [],
  );
});
test("cascade is required by dependent views, foreign keys and generated columns", () => {
  const ddl =
    "CREATE TABLE p(id int CONSTRAINT pk PRIMARY KEY,x int,y int generated always as (x+1) stored);CREATE TABLE c(id int REFERENCES p);CREATE VIEW v AS SELECT id FROM p;CREATE VIEW w AS SELECT id FROM v;";
  for (const drop of [
    "DROP VIEW v",
    "ALTER TABLE p DROP x",
    "DROP TABLE p",
    "ALTER TABLE p DROP CONSTRAINT pk",
    "ALTER TABLE p DROP COLUMN id",
  ])
    assert.throws(() => buildSchema(ddl + drop, pg), /Dependent/);
  assert.deepEqual(replay(ddl + "DROP VIEW v CASCADE").views, []);
  assert.deepEqual(
    replay(ddl + "ALTER TABLE p DROP CONSTRAINT pk CASCADE").relationships,
    [],
  );
  assert.deepEqual(
    replay(ddl + "ALTER TABLE p DROP x CASCADE")
      .getTable("p")
      .columns.map((c) => c.name),
    ["id"],
  );
  assert.deepEqual(replay(ddl + "DROP TABLE p CASCADE").views, []);
  const r = replay(
    ddl + "DROP VIEW v CASCADE; DROP TABLE IF EXISTS p, c, missing",
  );
  assert.equal(r.tables.length, 0);
});
test("invalid ALTER actions and dialect mixing are rejected", () => {
  const base = "CREATE TABLE t(a int,b int,KEY ix(a),KEY other(b));";
  for (const stmt of [
    "CHANGE a b int",
    "RENAME INDEX ix TO other",
    "DROP PRIMARY KEY",
    "DROP INDEX missing",
    "ADD c int AFTER z",
    "DROP CHECK missing",
    "MODIFY a int AFTER a",
  ])
    assert.throws(() => buildSchema(base + "ALTER TABLE t " + stmt, my));
  for (const stmt of [
    "ALTER a DROP EXPRESSION",
    "ALTER a DROP IDENTITY",
    "VALIDATE CONSTRAINT missing",
    "RENAME CONSTRAINT missing TO n",
    "CHANGE a b integer",
    "DROP INDEX idx",
    "MODIFY a int FIRST",
  ])
    assert.throws(() =>
      buildSchema("CREATE TABLE t(a int);ALTER TABLE t " + stmt, pg),
    );
  const m = replay(
    "CREATE TABLE t(a int);ALTER TABLE t ALTER a DROP EXPRESSION IF EXISTS, ALTER a DROP IDENTITY IF EXISTS, DROP CONSTRAINT IF EXISTS missing",
  );
  assert.equal(m.tables[0].columns.length, 1);
  for (const suffix of [
    "CREATE TABLE c(x int,CONSTRAINT f FOREIGN KEY(x) REFERENCES p(id));ALTER TABLE c DROP x",
    "CREATE TABLE c(x int,y int,CHECK(x>y));ALTER TABLE c DROP x",
    "CREATE TABLE c(x int,INDEX ix ((x+1)));ALTER TABLE c DROP x",
    "CREATE TABLE c(x int);CREATE INDEX ix ON c((x+1));ALTER TABLE c DROP x",
  ])
    assert.throws(
      () => buildSchema("CREATE TABLE p(id int primary key);" + suffix, my),
      /Dependent/,
    );
});
test("literal search_path preserves quoted namespaces and resets to public", () => {
  const m = replay(
    `CREATE SCHEMA "Sales";SET search_path TO "Sales", public;CREATE TABLE t(x int);SET search_path TO DEFAULT; CREATE TABLE t(b int); CREATE INDEX ix ON public.t(b); DROP INDEX ix;`,
  );
  assert.equal(m.getTable(["Sales", "t"]).columns[0].name, "x");
  assert.equal(m.getTable("t").columns[0].name, "b");
  assert.equal(m.indexes.length, 0);
  assert.throws(() => parse("SET search_path TO a,", pg));
});
test("reapplication, extension removal and MySQL key retention", () => {
  const extension = "CREATE EXTENSION hstore;";
  assert.throws(
    () => buildSchema(extension + extension, pg),
    /Duplicate extension/,
  );
  assert.throws(
    () => buildSchema("DROP EXTENSION hstore", pg),
    /Unknown extension/,
  );
  assert.deepEqual(
    replay(extension + "DROP EXTENSION hstore;DROP EXTENSION IF EXISTS hstore")
      .extensions,
    [],
  );
  const ddl = "CREATE TABLE a(id int,key ix(id),b int,KEY ordered(id DESC,b));";
  const m = replay(
    ddl +
      "CREATE TABLE IF NOT EXISTS a(c int);ALTER TABLE a DROP id; RENAME TABLE a TO b",
    my,
  );
  assert.deepEqual(
    m.indexes[0].columns.map((c) => c.name),
    ["b"],
  );
  assert.throws(() => buildSchema(ddl + ddl, my), /Duplicate table/);
  assert.throws(
    () => buildSchema(ddl + "CREATE TABLE b(c int); RENAME TABLE a TO b", my),
    /Duplicate table/,
  );
  assert.throws(
    () => buildSchema(ddl + "ALTER TABLE a RENAME COLUMN b TO id", my),
    /Duplicate column/,
  );
});
test("view and key dependency updates after renaming and index removal", () => {
  const sql =
    "CREATE TABLE a(id int, value int, CHECK(value>0));CREATE VIEW v AS SELECT id FROM a WHERE id>0; ALTER TABLE a RENAME id TO next_id; ALTER TABLE a RENAME TO b; ALTER TABLE b DROP value;";
  const m = replay(sql);
  assert.deepEqual(m.views[0].from, ["b"]);
  assert.deepEqual(m.views[0].columns, [["next_id"]]);
  assert.equal(m.tables[0].constraints.length, 0);
  const indexes = "CREATE TABLE t(id int); CREATE INDEX ix ON t(id);";
  assert.throws(
    () => buildSchema(indexes + "CREATE INDEX ix ON t(id)", pg),
    /Duplicate index/,
  );
  assert.throws(
    () => buildSchema(indexes + "DROP INDEX nope", pg),
    /Unknown index/,
  );
  assert.throws(
    () => buildSchema(indexes + "DROP INDEX nope ON t", my),
    /Unknown index/,
  );
  assert.throws(
    () => buildSchema(indexes + "ALTER TABLE t DROP CONSTRAINT nope", pg),
    /Unknown constraint/,
  );
  assert.throws(
    () => buildSchema(indexes + "CREATE INDEX nope ON t(absent)", pg),
    /Unknown column/,
  );
  assert.equal(
    replay(
      indexes +
        "CREATE INDEX IF NOT EXISTS ix ON t(id); DROP INDEX IF EXISTS nope; ALTER TABLE IF EXISTS nope ADD c int;",
    ).indexes.length,
    1,
  );
  assert.equal(
    replay("create table t(x int,index ix(x));drop index ix on t;", my).indexes
      .length,
    0,
  );
});
test("session grammar validates malformed statements and resets flags", () => {
  assert.deepEqual(
    replay("SET search_path TO 'east, public';CREATE TABLE t(a integer);")
      .tables[0].name,
    ["east", "t"],
  );
  assert.equal(
    validateSchema(
      "SET standard_conforming_strings=off;SET search_path TO public;CREATE TABLE t(a integer)",
      pg,
    ).valid,
    true,
  );
  assert.equal(
    validateSchema(
      "SET sql_mode=DEFAULT; SET NAMES utf8mb4; CREATE TABLE t(a integer)",
      my,
    ).valid,
    true,
  );
  for (const s of [
    "SET @x=0",
    "SET @@session foo=1",
    "SET NAMES",
    "SET NAMES latin1 COLLATE",
    "SET NAMES x trailing",
    "SET sql_mode",
    "SET sql_mode=1",
    "SET div_precision_increment=31",
  ])
    assert.throws(() => parse(s, my));
  for (const s of [
    "SET search_path =",
    "SET search_path = a b c",
    "SET search_path TO 2",
    "SET standard_conforming_strings TO nonsense",
  ])
    assert.throws(() => parse(s, pg));
});
test("index key parts, view chains and partial predicates follow their source columns", () => {
  const db = replay(
    "create table t(a int,b int,index idx (a desc, (b+1)));alter table t rename column a to x",
    my,
  );
  assert.equal(db.indexes[0].columns[0].name, "x");
  const pgModel = replay(
    "create table t(a int,b int);create index i on t(a) where b is not null; alter table t rename b to other;",
  );
  assert.equal(pgModel.indexes[0].where.left.name[0], "other");
});
test("schema-bound names, implicit indexes and inferred index names", () => {
  const d = replay(
    "CREATE TABLE t(a int,b int); CREATE INDEX ON t(a); CREATE INDEX ON t(a); CREATE INDEX ON t((a+b))",
  );
  assert.deepEqual(
    d.indexes.map((i) => i.name[0]),
    ["t_a_idx", "t_a_idx1", "t_expr_idx"],
  );
  const m = replay(
    "CREATE TABLE p(id int primary key);CREATE TABLE c(x int, y int, FOREIGN KEY(x) REFERENCES p(id), FOREIGN KEY(y) REFERENCES p(id), KEY(x), KEY ((x + 1))); CREATE INDEX iy ON c(y);",
    my,
  );
  assert.deepEqual(m.implicitIndexes, []);
  assert.equal(m.indexes.at(-1).name[0], "functional_index");
  assert.throws(
    () =>
      buildSchema(
        "CREATE SCHEMA s;CREATE VIEW s.v AS SELECT * FROM elsewhere; DROP SCHEMA s",
        pg,
      ),
    /not empty/,
  );
  assert.throws(
    () => buildSchema("CREATE TABLE t(a int);ALTER TABLE t ADD a int", pg),
    /Duplicate column/,
  );
  assert.throws(
    () =>
      buildSchema(
        "CREATE TABLE t(a int) PARTITION BY HASH(a);ALTER TABLE t DROP a",
        pg,
      ),
    /partition key/,
  );
});
test("column replacements retain key definitions and normalize nullability", () => {
  const t = replay(
    "CREATE TABLE t(id int primary key); ALTER TABLE t MODIFY id bigint NOT NULL",
    my,
  );
  assert.deepEqual(
    t.tables[0].columns[0].constraints.map((c) => c.kind),
    ["NotNull", "PrimaryKey"],
  );
  const m = replay(
    "CREATE TABLE t(a int null default 2);ALTER TABLE t ALTER a SET NOT NULL,ALTER a DROP NOT NULL; ALTER TABLE t ADD COLUMN IF NOT EXISTS a int;",
  );
  assert.deepEqual(
    m.tables[0].columns[0].constraints.map((c) => c.kind),
    ["Default"],
  );
});
test("subpartition references, partition removal, and explicit indexes follow table identity", () => {
  const a =
    "CREATE TABLE t(i int,j int, k int) PARTITION BY RANGE(i) SUBPARTITION BY HASH(j) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN (MAXVALUE));";
  const m = replay(
    a + "ALTER TABLE t RENAME COLUMN k TO note;ALTER TABLE t DROP note",
    my,
  );
  assert.equal(m.tables[0].partitionBy.subpartition.keys[0].name[0], "j");
  assert.deepEqual(
    replay(
      "CREATE TABLE p(x int) PARTITION BY RANGE(x);CREATE TABLE c PARTITION OF p DEFAULT;DROP TABLE p",
    ).tables,
    [],
  );
  assert.equal(
    replay(
      "CREATE TABLE p(a int);CREATE INDEX ix ON p(a);DROP INDEX ix ON p",
      my,
    ).indexes.length,
    0,
  );
  const f = replay(
    "CREATE TABLE p(id int primary key); CREATE TABLE c(id int, parent int,foreign key(parent) references p(id)); CREATE INDEX ix ON c((id+1));",
    my,
  );
  assert.equal(f.implicitIndexes.length, 1);
});
test("dropping a self-referenced unique key requires cascade", () => {
  const sql =
    "CREATE TABLE p(id int CONSTRAINT pk PRIMARY KEY,child int REFERENCES p(id));";
  assert.throws(
    () => buildSchema(sql + "ALTER TABLE p DROP CONSTRAINT pk", pg),
    /Dependent/,
  );
  assert.deepEqual(
    replay(sql + "ALTER TABLE p DROP CONSTRAINT pk CASCADE").relationships,
    [],
  );
  assert.throws(
    () =>
      buildSchema(
        "CREATE TABLE p(id int primary key,child int,FOREIGN KEY(child) REFERENCES p(id));ALTER TABLE p DROP id",
        my,
      ),
    /Dependent/,
  );
  assert.throws(() => parse("SET sql_mode = CONCAT('ANSI')", my));
});
test("PostgreSQL extension update keeps explicit and server-default versions distinct", () => {
  const create = "CREATE EXTENSION pg_trgm VERSION '1.3';";
  const updates =
    "ALTER EXTENSION pg_trgm UPDATE TO '1.4';ALTER EXTENSION pg_trgm UPDATE;";
  const statements = parse(updates, pg);
  assert.equal(statements[0].kind, "AlterExtension");
  assert.equal(statements[0].version, "'1.4'");
  assert.equal(statements[1].version, undefined);
  assert.deepEqual(replay(create + updates).extensions, ["pg_trgm"]);
  assert.throws(() => buildSchema(updates, pg), /Unknown extension/);
  assert.throws(
    () => parse("ALTER EXTENSION pg_trgm UPDATE TO 1.4", pg),
    /version string/,
  );
  assert.throws(() => parse(updates, my));
});
