import assert from "node:assert/strict";
import test from "node:test";
import { buildSchema } from "sql-ddl-kit";
import { compareStructure, orderChanges } from "../dist/structure.js";

const pg = (sql) => buildSchema(sql, { dialect: "postgresql", version: "19" });
const my = (sql) => buildSchema(sql, { dialect: "mysql", version: "26.10" });
const ordered = (a, b) => orderChanges(compareStructure(a, b).reverse(), a, b);

for (const db of [my, pg]) {
  test(db.name + " matches constraint sets without inventing names", () => {
    const a = db(
      "create table t(id int primary key, a int unique, check(a > 0), check(a < 9))",
    );
    const b = db(
      "create table t(id int, a int, check(a<9), unique(a), primary key(id), check(a>0))",
    );
    assert.deepEqual(compareStructure(a, b), []);
    const duplicate = db(
      "create table t(id int primary key, a int unique, check(a > 0), check(a < 9), check(a>0))",
    );
    const [change] = compareStructure(a, duplicate);
    assert.equal(change.kind, "add");
    assert.equal(change.name, undefined);
    assert.equal(change.after.kind, "Check");
    const named = (n) =>
      db("create table t(id int, constraint enough check(id>" + n + "))");
    const [modified] = ordered(named(3), named(4));
    assert.equal(modified.kind, "alter");
    assert.deepEqual(modified.name, ["enough"]);
    assert.equal(modified.after.tree.right.text, "4");
  });
  test(db.name + " identifies column order and table metadata", () => {
    const a = db("create table t(a int,b int)");
    const duplicate = db("create table t(a int,b int)");
    duplicate.tables[0].columns.push(duplicate.tables[0].columns[0]);
    assert.throws(() => compareStructure(duplicate, duplicate), /Ambiguous/);
    assert.equal(
      compareStructure(a, db("create table t(b int,a int)"))[0].object,
      "columnOrder",
    );
    assert.equal(
      compareStructure(a, db("create temporary table t(a int,b int)"))[0]
        .object,
      "table",
    );
    assert.throws(
      () => compareStructure(a, { ...a, tables: [...a.tables, ...a.tables] }),
      /Ambiguous/,
    );
    assert.throws(
      () => compareStructure({ ...a, tables: [...a.tables, ...a.tables] }, a),
      /Ambiguous/,
    );
    assert.throws(
      () =>
        compareStructure(
          a,
          db("create table t(a int,b int);create view v as select a from t"),
        ),
      /views/,
    );
  });
  test(
    db.name +
      " sequences column additions and reverses generated/index dependencies",
    () => {
      const a = db("create table t(id int)");
      const b = db(
        "create table t(id int,a int,b int generated always as (abs(a)) stored, c int);create index ix on t(b,id)",
      );
      const forward = ordered(a, b).map((c) => c.name[0]);
      assert.deepEqual(
        forward.filter((c) => c !== "ix"),
        ["a", "b", "c"],
      );
      assert.ok(forward.indexOf("ix") > forward.indexOf("b"));
      const reverse = ordered(b, a).map((c) => c.name[0]);
      assert.ok(reverse.indexOf("ix") < reverse.indexOf("b"));
      assert.ok(reverse.indexOf("b") < reverse.indexOf("a"));
    },
  );
  test(db.name + " foreign keys order table creation and removal", () => {
    const empty = db("");
    const full = db(
      "create table parent(id int primary key);create table child(id int, pid int, constraint fk foreign key(pid) references parent(id));create index ix on child(id)",
    );
    assert.deepEqual(
      ordered(empty, full).map((c) => c.table[0]),
      ["parent", "child", "child"],
    );
    assert.deepEqual(
      orderChanges(compareStructure(full, empty), full, empty).map(
        (c) => c.table[0],
      ),
      ["child", "child", "parent"],
    );
  });
}

test("MySQL options and partition bounds retain their own identities", () => {
  const a = my(
    "create table t(id int) engine=InnoDB partition by range(id) (partition p values less than(5))",
  );
  const b = my(
    "create table t(id int) engine=InnoDB charset=utf8mb4 partition by range(id) (partition p values less than(6))",
  );
  const changes = compareStructure(a, b);
  assert.deepEqual(
    changes.map((c) => c.object),
    ["partition", "option"],
  );
  assert.deepEqual(changes[1].name, ["CHARSET"]);
  assert.equal(compareStructure(b, a)[1].kind, "drop");
});
test("PostgreSQL partitions follow parents and bounds cannot disappear", () => {
  const sql =
    "create table p(x int) partition by range(x);create table c partition of p for values from (1) to (10)";
  assert.deepEqual(
    ordered(pg(""), pg(sql)).map((c) => c.table[0]),
    ["p", "c"],
  );
  assert.deepEqual(
    compareStructure(pg(sql), pg(sql.replace("(10)", "(11)")))[0].name,
    ["partitionOf"],
  );
});
test("PostgreSQL index methods, operator classes, filters and options", () => {
  for (const method of ["gin", "gist", "brin"]) {
    const db = pg(
      "create table t(id int);create index idx on t using " + method + "(id)",
    );
    assert.equal(
      compareStructure(
        pg("create table t(id int)"),
        db,
      )[0].after.method.toLowerCase(),
      method,
    );
  }
  const sql =
    "create table docs(title text, n int);create index idx on docs(lower(title),n desc) where n > 1";
  for (const to of [
    sql.replace("lower", "upper"),
    sql.replace("desc", "asc"),
    sql.replace("> 1", "> 2"),
  ])
    assert.equal(compareStructure(pg(sql), pg(to))[0].kind, "alter");
  const vector = (sql) =>
    buildSchema(
      "create table t(v vector(3));create index idx on t using hnsw (v vector_" +
        sql,
      { dialect: "postgresql", version: "19", extensions: ["vector"] },
    );
  const base = vector("cosine_ops) with (m=16)");
  for (const s of ["l2_ops) with (m=16)", "cosine_ops) with (m=32)"])
    assert.equal(compareStructure(base, vector(s))[0].kind, "alter");
});
test("MySQL index prefix lengths, ordering, declaration location and specialized flags", () => {
  const sql = "create table t(a varchar(128), b text, g geometry not null)";
  const inline = my(sql.slice(0, -1) + ",index ix(a))");
  assert.deepEqual(
    compareStructure(inline, my(sql + ";create index ix on t(a)")),
    [],
  );
  for (const [tail, flag] of [
    ["create fulltext index ix on t(b)", "fulltext"],
    ["create spatial index ix on t(g)", "spatial"],
  ]) {
    assert.equal(
      compareStructure(my(sql), my(sql + ";" + tail))[0].after[flag],
      true,
    );
  }
  const prefix = my(sql + ";create index ix on t(a(8) desc)");
  assert.equal(compareStructure(inline, prefix)[0].after.columns[0].prefix, 8);
});
test("Split cyclic creation plans and order new foreign keys after referenced keys", () => {
  const a = pg("create table p(id int);create table c(pid int)");
  const b = pg(
    "create table p(id int,unique(id));create table c(pid int,foreign key(pid) references p(id))",
  );
  assert.deepEqual(
    ordered(a, b).map((c) => c.after.kind),
    ["Unique", "ForeignKey"],
  );
  assert.deepEqual(
    ordered(b, a).map((c) => c.before.kind),
    ["ForeignKey", "Unique"],
  );
  const cyclic = pg(
    "create table a(id int primary key,x int);create table b(id int primary key,x int references a(id));alter table a add foreign key(x) references b(id)",
  );
  assert.equal(ordered(pg(""), cyclic).length, 2);
  assert.throws(() => ordered(cyclic, pg("")), /Cyclic/);
});

test("Key dependencies span changes to existing tables and implicit primary references", () => {
  const base = pg("create table p(id int); create table c(x int)");
  const next = pg(
    "create table p(id int, code int, primary key(id), check(id>0)); create unique index code_key on p(code); create table c(x int, code int references p(code), check(x>=0))",
  );
  const list = ordered(base, next);
  assert.ok(
    list.findIndex((c) => c.object === "index") <
      list.findIndex((c) => c.table[0] === "c" && c.object === "column"),
  );
  assert.deepEqual(ordered(next, next), []);
  const more = pg(
    "create table p(id int, code int, primary key(id), check(id>0)); create unique index code_key on p(code); create table c(x int, code int references p(code), check(x>=0), other int references p)",
  );
  assert.equal(ordered(next, more)[0].name[0], "other");
  const a = pg("create table t(x int);create index i on t(x)");
  const b = pg("create table t(x bigint);create index i on t(x desc)");
  assert.deepEqual(
    ordered(a, b).map((c) => c.object),
    ["column", "index"],
  );
});
test("Self references use inline unique indexes in the same CREATE TABLE", () => {
  const full = my(
    "create table t(id int primary key, code int, parent int, unique key by_code(code), foreign key(parent) references t(code))",
  );
  assert.deepEqual(
    ordered(my(""), full).map((c) => c.object),
    ["table", "index"],
  );
  const base = pg("create table p(code int);create table c(x int)");
  const refs = pg(
    "create table p(code int);create unique index u on p(code); create table c(x int references p(code))",
  );
  assert.deepEqual(
    ordered(base, refs).map((c) => c.object),
    ["index", "constraint"],
  );
  const external = pg(
    "create table books(id int, owner_id int references accounts)",
  );
  assert.equal(ordered(pg(""), external)[0].object, "table");
});
