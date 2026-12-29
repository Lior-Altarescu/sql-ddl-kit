import assert from "node:assert/strict";
import test from "node:test";
import { assessImpact } from "../dist/index.js";

const pg = { dialect: "postgresql", version: "18" },
  my = { dialect: "mysql", version: "9.7" };
const before = "CREATE TABLE parent_rows(id INT);",
  after = before + "CREATE INDEX ix ON parent_rows(id);";
const record = {
  version: "18",
  name: "parent_rows",
  estimated_rows: "23",
  total_bytes: "1000",
};
const opts = { schema: "app", query: async () => [record] };
const report = (options = {}, target = pg) =>
  assessImpact(before, after, target, { ...opts, ...options });

test("catalog thresholds are inclusive and preserve exact large counts", async () => {
  const small = await report();
  assert.equal(small.status, "review");
  assert.deepEqual(small.thresholds, {
    largeRows: 1000000,
    largeBytes: 1073741824,
  });
  assert.equal(small.tables[0].size, "below-threshold");
  assert.equal((await report({ largeRows: 23 })).status, "elevated");
  assert.equal((await report({ largeBytes: 1000 })).status, "elevated");
  const total_bytes = "18446744073709551615";
  const big = await report({
    query: async () => [{ ...record, total_bytes, estimated_rows: null }],
  });
  assert.equal(big.status, "elevated");
  assert.equal(big.tables[0].totalBytes, total_bytes);
  assert.ok(!("warnings" in big.tables[0]));
  assert.equal(big.plan.summary.risk, "high");
  assert.ok(JSON.stringify(big));
});
test("unknown and missing estimates cannot clear review, risk stays independent", async () => {
  for (const rows of [
    [],
    [{ ...record, total_bytes: null }],
    [{ ...record, estimated_rows: null }],
  ]) {
    const query = async () => rows;
    assert.equal((await report({ query })).status, "unknown");
    const drop = await assessImpact(before, "", pg, { schema: "app", query });
    assert.equal(drop.status, "unknown");
    assert.equal(drop.tables[0].size, "unknown");
  }
});
test("one read-only query covers each affected source including constraint parents", async () => {
  const base =
    "create table app.a(id int primary key);create table app.b(a_id int);";
  let calls = 0;
  const result = await assessImpact(
    base,
    base +
      "alter table app.b add constraint ref_a foreign key (a_id) references app.a(id);create index b_i on app.b(a_id);",
    pg,
    {
      schema: "app",
      query: async (sql) => {
        calls++;
        assert.match(sql, /^SELECT .*server_version_num/);
        assert.match(sql, /pg_total_relation_size/);
        assert.doesNotMatch(sql, /COUNT\(\*\)/i);
        return [
          { ...record, name: "b" },
          { ...record, name: "a" },
        ];
      },
    },
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    result.tables.map((t) => t.table),
    ["a", "b"],
  );
  assert.ok(!("warnings" in result.tables[0]));
  assert.equal(result.status, "review");
});
test("never interpolate untrusted identifiers into catalog SQL", async () => {
  for (const target of [pg, my]) {
    const q = target === pg ? '"' : "`";
    const name = "bad';--☃";
    const base = "create table " + q + name + q + "(id int);";
    const result = await assessImpact(
      base,
      base + "create index ix on " + q + name + q + "(id);",
      target,
      {
        schema: "evil';--",
        query: async (sql) => {
          assert.doesNotMatch(sql, /evil|bad'|;--/);
          if (target === my) assert.match(sql, /information_schema.TABLES/);
          return [{ ...record, version: target.version, name }];
        },
      },
    );
    assert.equal(result.tables[0].table, name);
  }
});
test("new tables and non-table objects need no source footprint query", async () => {
  const options = { schema: "app", query: async () => assert.fail() };
  for (const [b, a] of [
    ["", after],
    [before, before],
    [before, before + "create view v as select id from parent_rows;"],
  ]) {
    assert.deepEqual((await assessImpact(b, a, pg, options)).tables, []);
  }
});
test("reject wrong targets, cross-schema ambiguity and invalid limits", async () => {
  const snap = {
    ...pg,
    format: "sql-ddl-kit-diff/v1",
    schema: "app",
    sql: before,
  };
  assert.equal((await assessImpact(snap, after, pg, opts)).status, "review");
  await assert.rejects(
    assessImpact(snap, after, pg, { ...opts, schema: "elsewhere" }),
    /namespace/,
  );
  await assert.rejects(report({}, { dialect: "postgresql" }), /version/);
  await assert.rejects(report({ schema: "bad\0" }), /nonempty/);
  await assert.rejects(
    assessImpact("CREATE TABLE x.t(i int);", "", pg, opts),
    /single source/,
  );
  for (const n of [0, 1.2, 2 ** 53])
    await assert.rejects(report({ largeRows: n }), /threshold/);
});
test("server errors and inconsistent metadata are surfaced", async () => {
  for (const rows of [
    [record, record],
    [{ ...record, name: "bad" }],
    [{ ...record, name: null }],
    [{ ...record, version: "19" }],
    [{ ...record, total_bytes: 1 }],
    [{ ...record, estimated_rows: "-1" }],
  ]) {
    await assert.rejects(
      report({ query: async () => rows }),
      /statistic|version/,
    );
  }
  await assert.rejects(
    report({
      query: async () => {
        throw Error("permission denied");
      },
    }),
    /permission denied/,
  );
});

test("a new empty child can still require locking an existing parent", async () => {
  const source = "CREATE TABLE parent_rows(id INT PRIMARY KEY);";
  const result = await assessImpact(
    source,
    source +
      "CREATE TABLE child_rows(purchase_id INT REFERENCES parent_rows(id));",
    pg,
    { ...opts, largeRows: 10 },
  );
  assert.equal(result.status, "elevated");
  assert.deepEqual(
    result.tables.map((t) => t.table),
    ["parent_rows"],
  );
  assert.ok(!("warnings" in result.tables[0]));
});
