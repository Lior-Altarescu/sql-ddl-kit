import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
const pg = { dialect: "postgresql", version: "18" };
const diff = (a, b, o) => diffSchemas(a, b, pg, o);
const tree = "CREATE TABLE p(x int); CREATE TABLE c(y int) INHERITS (p);";
const changed = "CREATE TABLE p(x text); CREATE TABLE c(z int) INHERITS (p);";
const opts = { transaction: true, rebuildEmptyTables: [["p"], ["c"]] };

test("Single-parent inheritance keeps local attributes separate", () => {
  assert.equal(diff(tree, tree).identical, true);
  const result = diff(
    "",
    tree + 'CREATE TABLE f() INHERITS ("p");CREATE TABLE more(z text);',
  );
  assert.match(
    result.sql,
    /CREATE TABLE "p".*CREATE TABLE "c" \("y" int\) INHERITS \("p"\);.*"f" \(\) INHERITS \("p"\);.*"more"/is,
  );
  assert.match(diff("CREATE TABLE p(x int);", tree).sql, /INHERITS/);
  assert.match(
    diff("", 'create table "a""b"(x int);create table c() inherits ("a""b")')
      .sql,
    /INHERITS \("a""b"\)/,
  );
  assert.equal(
    diff("create table inherits(id int)", "create table inherits(id int)")
      .identical,
    true,
  );
});
test("Inheritance changes require a guarded rebuild for both tables", () => {
  assert.throws(() => diff(tree, changed), /inheritance/);
  assert.throws(
    () => diff(tree, changed, { ...opts, rebuildEmptyTables: [["c"]] }),
    /inheritance/,
  );
  assert.throws(
    () => diff(tree, tree, { ...opts, rebuildEmptyTables: [["p"]] }),
    /inheritance/,
  );
  assert.throws(() => diff(tree, tree.replace("(p)", "(z)")), /inheritance/);
  assert.throws(
    () => diff(tree.replace("INHERITS (p)", ""), tree),
    /inheritance/,
  );
  assert.throws(
    () =>
      diff(tree, tree, {
        renames: [{ object: "table", from: ["p"], to: ["x"] }],
      }),
    /manual review/,
  );
  const r = diff(tree, changed, opts);
  assert.equal(r.risk.level, "critical");
  assert.match(
    r.sql,
    /LOCK TABLE "p", "c".*EXISTS .*DROP TABLE "p", "c" RESTRICT;.*INHERITS \("p"\);.*COMMIT;/s,
  );
});
test("Malformed, unsupported or ambiguous inheritance fails closed", () => {
  for (const sql of [
    "create table x() inherits (p,q)",
    "create table x() inherits (3)",
    "create table x() inherits ()",
    "create table x() inherits (p) extra",
    "create table x() inherits",
    "create table x() inherits (",
    "create temporary table x() inherits (p)",
    "create table x() inherits (z)",
    "create table x(x int) inherits (p)",
    "create table x() inherits (c)",
    "create table x() inherits (p);drop table x",
  ])
    assert.throws(() => diff("", tree + sql), /inheritance/, sql);
  assert.throws(
    () => diff("", "create table c() inherits (p);create table p(x int);"),
    /inheritance/,
  );
});
test("Recreate explicitly qualified tables only, including both homonyms when the other goes away", () => {
  const a = "CREATE SCHEMA x;CREATE TABLE x.t(i int);CREATE TABLE t(i int);";
  const b = "CREATE SCHEMA x;CREATE TABLE x.t(j int,i int);";
  const r = diff(a, b, {
    transaction: true,
    rebuildEmptyTables: [["x", "t"], ["t"]],
  });
  assert.match(r.sql, /DROP TABLE "x"."t", "t" RESTRICT/);
  assert.throws(
    () =>
      diff(a, b, { transaction: true, rebuildEmptyTables: [["public", "t"]] }),
    /Rebuild requires/,
  );
});
test("PostgreSQL reuses matching local indexes without postponing unrelated referenced unique keys", () => {
  const b =
    "create table p(i int,j int,k int) partition by list(i);create table c partition of p (primary key(i,j)) for values in (1);create index local_ix on c(i,j);create index parent_ix on p(i,j);create unique index ux on p(i,k);create table d(i int,k int, foreign key(i,k) references p(i,k));";
  assert.match(
    diff("", b).sql,
    /UNIQUE INDEX "ux".*CREATE TABLE "d".*INDEX "local_ix".*INDEX "parent_ix"/s,
  );
});
test("Removing only inheritance must not collapse to an empty diff", () => {
  assert.throws(
    () => diff(tree, tree.replace("INHERITS (p)", "")),
    /inheritance/,
  );
  assert.match(diff("CREATE TABLE old(i int);", tree).sql, /DROP TABLE/);
});
test("A matching unique local key is created before its partitioned index", () => {
  const ddl =
    "create table p(i int,j int) partition by list(i);create table c partition of p (unique(i,j)) for values in (1);create unique index ux on p(i,j);";
  assert.match(diff("", ddl).sql, /CREATE TABLE "c".*UNIQUE INDEX "ux"/s);
});
