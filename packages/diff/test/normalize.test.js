import assert from "node:assert/strict";
import test from "node:test";
import { buildSchema } from "sql-ddl-kit";
import { normalizeSchema } from "../dist/normalize.js";

const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
function projection(sql, target) {
  const schema = buildSchema(sql, target);
  const original = structuredClone(schema.tables);
  const model = normalizeSchema(schema, target);
  assert.deepEqual(schema.tables, original);
  assert.deepEqual(normalizeSchema(model, target).tables, model.tables);
  assert.equal(model.getTable(model.tables[0].name), model.tables[0]);
  assert.equal(model.getTable("missing"), undefined);
  return JSON.parse(
    JSON.stringify(model.tables, (key, value) =>
      ["start", "end", "expression"].includes(key) ? undefined : value,
    ),
  );
}
function same(a, b, target) {
  assert.deepEqual(projection(a, target), projection(b, target));
}
function different(a, b, target) {
  assert.notDeepEqual(projection(a, target), projection(b, target));
}
test("MySQL catalog equivalences on all supported targets", () => {
  for (const version of ["9.7", "26.7", "26.10"])
    same(
      `CREATE TABLE t(n INT SIGNED NULL DEFAULT NULL,d DECIMAL(8),m CHAR,b BIT,t TIMESTAMP,z DATETIME(0),v CHARACTER VARYING(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,p INTEGER PRIMARY KEY,a REAL,i INT GENERATED ALWAYS AS ((p+1)),bool_col BOOLEAN,x BINARY,y NUMERIC)
  ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
      `CREATE TABLE t(n INTEGER,d NUMERIC(8,0),m CHAR(1),b BIT(1),t TIMESTAMP(0),z DATETIME,v VARCHAR(20) CHARSET UTF8MB4 COLLATE UTF8MB4_BIN,p INT4 PRIMARY KEY NOT NULL,a DOUBLE,i INT GENERATED ALWAYS AS (p+1) VIRTUAL,bool_col TINYINT(1),x BINARY(1),y DECIMAL(10,0))
  ENGINE=INNODB DEFAULT CHARSET UTF8MB4 COLLATE UTF8MB4_BIN`,
      { ...mysql, version },
    );
});
test("PostgreSQL catalog equivalences, quoted identifiers and default virtual storage", () => {
  for (const version of ["18", "19"])
    same(
      `CREATE TABLE T (n INT NULL DEFAULT ((null)), d DECIMAL(8), m CHAR, b BIT, t TIMESTAMP WITHOUT TIME ZONE, z TIME WITH TIME ZONE, v CHARACTER VARYING(20), p INT PRIMARY KEY, a FLOAT(20), i INT GENERATED ALWAYS AS (p+1))`,
      `CREATE TABLE "t"(n INTEGER, d NUMERIC(8,0), m CHAR(1), b BIT(1), t TIMESTAMP, z TIMETZ, v VARCHAR(20), p INT4 PRIMARY KEY NOT NULL, a REAL, i INT GENERATED ALWAYS AS (p+1) VIRTUAL)`,
      { ...pg, version },
    );
  same(
    "create table t(a float, b float(25), c INT8[], d timestamp(3) WITH TIME ZONE)",
    "create table t(a float8, b double precision, c bigint[], d timestamptz(3))",
    pg,
  );
});
test("Safe predicate spelling, primary key nullability and explicit visibility", () => {
  for (const target of [pg, mysql]) {
    same(
      "create table t(a integer NOT NULL, b BOOLEAN DEFAULT TRUE, primary key(a), check ((a!=1)))",
      "create table t(a int, b BOOL DEFAULT true, primary key(a), check (a<>1))",
      target,
    );
    different(
      "create table t(a int, b int generated always as (a+1) stored)",
      "create table t(a int,b int generated always as (a+1) virtual)",
      target,
    );
    different(
      "create table t(a int check (a>1))",
      "create table t(a int check (a>2))",
      target,
    );
  }
  same("create table t(x INT VISIBLE)", "create table t(x INT)", mysql);
  different(
    "create table t(x int invisible,y int)",
    "create table t(x INT,y int)",
    mysql,
  );
});
test("REAL respects SQL modes and declines to guess after a session change", () => {
  same("create table t(x REAL)", "create table t(x FLOAT)", {
    ...mysql,
    sqlMode: "ANSI",
  });
  same("create table t(x REAL)", "create table t(x FLOAT)", {
    ...mysql,
    sqlMode: ["STRICT_TRANS_TABLES", "REAL_AS_FLOAT"],
  });
  different(
    "SET sql_mode='ANSI';create table t(x REAL)",
    "SET sql_mode='ANSI';create table t(x DOUBLE)",
    mysql,
  );
});
test("Preserve storage, names, custom types, literals and domain defaults", () => {
  for (const [left, right] of [
    ["integer unsigned", "integer signed"],
    ["enum('A','b')", "enum('a','b')"],
    ["text collate utf8mb4_bin", "text collate utf8mb4_general_ci"],
    ["varchar(3) character set 'utf8mb4'", "varchar(3) character set 'latin1'"],
    ["int default (1)", "int default 1"],
    ["timestamp(3)", "timestamp"],
  ])
    different(
      "CREATE TABLE t(x " + left + ")",
      "CREATE TABLE t(x " + right + ")",
      mysql,
    );
  for (const [left, right] of [
    ['"Currency"', '"currency"'],
    ['"int"', "int"],
    ["money_type default null", "money_type"],
    ["timestamp", "timestamptz"],
    ["numeric", "numeric(10)"],
    ['text collate "C"', "text"],
    ["int constraint n not null primary key", "int primary key"],
    ["int not null default null", "int not null"],
    ["serial", "integer"],
    ["text default 'TRUE'", "text default 'true'"],
  ])
    different(
      "CREATE TABLE t(x " + left + ")",
      "CREATE TABLE t(x " + right + ")",
      pg,
    );
  different('create table "T"(x int)', "create table t(x int)", pg);
});
test("PostgreSQL domains can shadow int4 and override DEFAULT NULL", () => {
  const prefix =
    "CREATE DOMAIN public.int4 AS text DEFAULT 'foo'; SET search_path=public,pg_catalog; CREATE TABLE t(a ";
  different(prefix + "int4)", prefix + "integer)", pg);
  different(prefix + "int4)", prefix + "int4 DEFAULT NULL)", pg);
  const settings = {
    ...pg,
    catalogTypes: [{ name: "int4" }],
    plugins: [{ extension: "local", types: [{ name: "int8" }] }],
  };
  different("create table t(a int4)", "create table t(a int)", settings);
  different("create table t(a int8)", "create table t(a bigint)", settings);
});
test("Compare default B-tree ordering without losing DESC or custom methods", () => {
  for (const target of [pg, mysql]) {
    const check = (sql) => {
      const schema = buildSchema(
        "create table t(x int); create index i on t " + sql,
        target,
      );
      const original = structuredClone(schema.indexes);
      const [index] = normalizeSchema(schema, target).indexes;
      assert.deepEqual(schema.indexes, original);
      return [index.method, index.columns[0].order];
    };
    assert.deepEqual(check("(x ASC)"), check("(x)"));
    assert.deepEqual(check("(x desc)"), [undefined, "DESC"]);
    if (target === pg) {
      assert.deepEqual(check("using btree (x asc)"), check("(x)"));
      assert.deepEqual(check('using "Btree" (x)'), ["Btree", null]);
      assert.deepEqual(check("using hash(x)"), ["hash", null]);
    }
  }
});
test("Equivalent reference quoting preserves significant identifier case and bare functions", () => {
  for (const target of [pg, mysql]) {
    const q = target === pg ? '"' : "`";
    const sql =
      "CREATE TABLE t(x INT, y INT GENERATED ALWAYS AS (abs((-x))+1) STORED)";
    same(sql, sql.replace("-x", "-" + q + "x" + q), target);
  }
  different(
    'CREATE TABLE t("X" int,x int, y int generated always as ("X"+1) stored)',
    'CREATE TABLE t("X" int,x int, y int generated always as (x+1) stored)',
    pg,
  );
  different(
    'CREATE TABLE t("current_date" date, CHECK ("current_date" IS NOT NULL))',
    'CREATE TABLE t("current_date" date, CHECK (current_date IS NOT NULL))',
    pg,
  );
});

test("reordering DEFAULT and NOT NULL leaves the catalog unchanged", () => {
  for (const target of [pg, mysql]) {
    const left = "create table t(a int default 7 not null)";
    const right = "create table t(a int not null default 7)";
    same(left, right, target);
    different(left, right.replace("7", "8"), target);
    different(left, right.replace("not null", ""), target);
  }
});
test("LIKE ESCAPE expressions participate in normalization", () => {
  same(
    'create table t(s text, esc text, check(s like s escape "esc"))',
    "create table t(s text, esc text, check(s like s escape esc))",
    pg,
  );
});
