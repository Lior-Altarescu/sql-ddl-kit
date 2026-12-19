import { test } from "node:test";
import assert from "node:assert/strict";
import { planPreflight, runPreflight } from "../dist/index.js";
const target = { dialect: "postgresql", version: "18" };
const table = (def) => "CREATE TABLE t(" + def + ");";
const before = table("a int");
const required = table("a int not null");
const count = (n) => async () => [{ incompatible_rows: n }];
test("existing nulls block SET NOT NULL without exposing records", async () => {
  const plan = planPreflight(before, required, target);
  assert.equal(
    plan.checks[0].sql,
    'SELECT COUNT(*) AS incompatible_rows FROM "t" WHERE "a" IS NULL',
  );
  const result = await runPreflight(before, required, target, count(4n));
  assert.equal(result.status, "blocked");
  assert.equal(result.checks[0].count, "4");
  assert.equal(
    (await runPreflight(before, required, target, count(0))).status,
    "pass",
  );
});
test("driver counts preserve precision, fail closed on invalid or failed results", async () => {
  const run = (query) => runPreflight(before, required, target, query);
  assert.equal(
    (await run(count("9223372036854775807"))).checks[0].count,
    "9223372036854775807",
  );
  for (const n of [NaN, 1.2, 2 ** 54, "1.0", null, {}, false, "-1", -1n])
    await assert.rejects(run(count(n)), /exact/);
  for (const rows of [[], [{}, {}]])
    await assert.rejects(
      run(async () => rows),
      /exact/,
    );
  await assert.rejects(
    run(async () => {
      throw Error("timeout");
    }),
    /timeout/,
  );
});
test("checks quote each identifier, including embedded delimiters", () => {
  for (const [dialect, version, q] of [
    ["mysql", "9.7", "`"],
    ["postgresql", "18", '"'],
  ]) {
    const col = q + "a" + q + q + "b" + q;
    const sql = (suffix) =>
      "CREATE TABLE " +
      q +
      "s" +
      q +
      "." +
      q +
      "order" +
      q +
      "(" +
      col +
      " int" +
      suffix +
      ");";
    assert.equal(
      planPreflight(sql(""), sql(" not null"), { dialect, version }).checks[0]
        .sql,
      "SELECT COUNT(*) AS incompatible_rows FROM " +
        q +
        "s" +
        q +
        "." +
        q +
        "order" +
        q +
        " WHERE " +
        col +
        " IS NULL",
    );
  }
});
test("unsupported expressions never execute and cannot pass", async () => {
  for (const predicate of ["abs(a)>0", "a+1>0", "a::text IS NOT NULL"]) {
    const r = await runPreflight(
      before,
      table("a int, check(" + predicate + ")"),
      target,
      async () => assert.fail(),
    );
    assert.equal(r.status, "unknown");
  }
  const plan = planPreflight(
    before,
    table("a int,check(a is not null or a >= 1.2)"),
    target,
  );
  assert.match(
    plan.checks[0].sql,
    /WHERE NOT \(\("a" IS NOT NULL\) OR \("a" >= 1.2\)\)/,
  );
});
test("unsupported changes coexist with positive findings and block unsafe reads", async () => {
  for (const [from, to] of [
    [before, table("a varchar(4)")],
    [before, table("a int default 5")],
    [before, table("a int,b int default 5")],
    [before, table("a int,b int,unique(b)")],
    [before, table("a bigint,unique(a)")],
    [
      before,
      table("a int references p(id)") + "create table p(id int primary key);",
    ],
    [
      before,
      before + "ALTER TABLE t ADD CONSTRAINT positive CHECK (a>1) NOT VALID;",
    ],
  ]) {
    const r = await runPreflight(from, to, target, async () =>
      assert.fail("must not read a future column"),
    );
    assert.equal(r.status, "unknown", to);
  }
  const mixed = await runPreflight(
    before,
    table("a text not null"),
    target,
    count(1),
  );
  assert.equal(mixed.status, "blocked");
  assert.equal(mixed.unsupported.length, 1);
});
test("missing backfills, discarded values and discarded rows are counted", async () => {
  for (const [from, to, kind] of [
    [before, table("a int,b int not null"), "missing-backfill"],
    [table("a int,b int"), before, "discarded-values"],
    [before, "", "discarded-rows"],
  ]) {
    const result = await runPreflight(from, to, target, count(2));
    assert.equal(result.status, "blocked");
    assert.equal(result.checks[0].kind, kind);
  }
  for (const to of [
    before,
    table("a int,b int"),
    before + "create index ix on t(a);",
  ]) {
    assert.equal(
      (await runPreflight(before, to, target, async () => assert.fail()))
        .status,
      "pass",
    );
  }
});
test("source snapshots, multiple checks and safe no-op widening", async () => {
  const snap = {
    format: "sql-ddl-kit-diff/v1",
    ...target,
    schema: "public",
    sql: table("a varchar(20)"),
  };
  const r = await runPreflight(
    snap,
    table("a varchar(10) not null"),
    target,
    count("0"),
  );
  assert.deepEqual(
    r.checks.map((c) => c.kind),
    ["not-null", "length"],
  );
  assert.equal(
    (await runPreflight(snap, table("a varchar(50)"), target, count(1))).status,
    "pass",
  );
  assert.equal(
    planPreflight(before, table("a int unique"), target).checks.length,
    1,
  );
});
test("validation of a PostgreSQL NOT VALID constraint checks historical rows", async () => {
  for (const [constraint, kind] of [
    ["CHECK (a>0)", "check"],
    ["FOREIGN KEY (a) REFERENCES p(id)", "foreign-key"],
  ]) {
    const source =
      "CREATE TABLE p(id int primary key);" +
      before +
      "ALTER TABLE t ADD CONSTRAINT valid " +
      constraint +
      " NOT VALID;";
    const r = await runPreflight(
      source,
      source + "ALTER TABLE t VALIDATE CONSTRAINT valid;",
      target,
      count(1),
    );
    assert.equal(r.status, "blocked");
    assert.equal(r.checks[0].kind, kind);
  }
});
