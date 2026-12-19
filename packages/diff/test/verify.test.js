import { verifyMigration } from "./sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { planMigration, compareSchemas, previewDDL } from "../dist/analysis.js";
const target = { dialect: "postgresql", version: "19" };
const before = "CREATE TABLE docs(id INT);";
const after = "CREATE TABLE docs(id INT, label TEXT);";
const snapshot = (sql) => ({
  format: "sql-ddl-kit-diff/v1",
  schema: "public",
  ...target,
  sql,
});
test("SQL, snapshot and drift inputs interoperate", () => {
  assert.equal(
    compareSchemas(snapshot(before), snapshot(after), target).length,
    1,
  );
  assert.equal(
    planMigration(before, snapshot(after), target).changes.length,
    1,
  );
  assert.equal(
    previewDDL(snapshot(before), after, target),
    previewDDL(before, after, target),
  );
  assert.throws(
    () => previewDDL(snapshot(before), after, { ...target, version: "18" }),
    /mismatch/,
  );
});
function setup() {
  const closed = [],
    executed = [];
  const make = (schema, ddl = after) => {
    let loaded = false;
    return {
      schema,
      query: async () => [
        loaded && ddl
          ? { version: "19", name: "docs", ddl }
          : { version: "19", name: null },
      ],
      execute: async (sql) => {
        executed.push(sql);
        loaded = true;
      },
      dispose: async () => {
        closed.push(schema);
      },
    };
  };
  const db = { actual: make("actual"), expected: make("expected") };
  return {
    db,
    closed,
    executed,
    make,
    options: { createSandbox: async (role) => db[role] },
  };
}
test("independent catalogs, row assertions and empty transitions", async () => {
  const { options, closed, executed } = setup();
  const data = {
    seed: async (db) => db.execute("seed"),
    check: async () => true,
  };
  const result = await verifyMigration(before, after, target, {
    ...options,
    data,
  });
  assert.equal(result.verifiedTables, 1);
  assert.equal(result.dataChecked, true);
  assert.deepEqual(executed, [before, "seed", result.sql, after]);
  assert.deepEqual(closed, ["expected", "actual"]);
  assert.equal(
    (await verifyMigration("", "", target, setup().options)).verifiedTables,
    0,
  );
});
test("verification fails closed and disposes even if setup or inspection fails", async () => {
  for (const [patch, pattern] of [
    [(x) => (x.db.expected = x.db.actual), /distinct/],
    [(x) => (x.db.expected.query = x.db.actual.query), /distinct/],
    [(x) => (x.db.expected.schema = "actual"), /distinct/],
    [async (x) => x.db.actual.execute("nonempty"), /empty/],
    [async (x) => x.db.expected.execute("nonempty"), /empty/],
    [(x) => (x.db.actual = x.make("actual", before)), /mismatch/],
    [(x) => (x.db.expected = x.make("expected", "")), /Incomplete/],
    [
      (x) =>
        (x.options.data = { seed: async () => {}, check: async () => false }),
      /Data verification/,
    ],
    [
      (x) =>
        (x.db.expected.execute = async () => {
          throw Error("database error");
        }),
      /database error/,
    ],
    [
      (x) =>
        (x.options.createSandbox = async (role) => {
          if (role === "expected") throw Error("factory");
          return x.db.actual;
        }),
      /factory/,
    ],
  ]) {
    const x = setup();
    await patch(x);
    await assert.rejects(
      verifyMigration(before, after, target, x.options),
      pattern,
    );
    assert.equal(x.closed.at(-1), "actual");
  }
  const { options, closed } = setup();

  await assert.rejects(
    verifyMigration("", "", { dialect: "mysql" }, options),
    /explicit/,
  );
  await assert.rejects(
    verifyMigration("CREATE SCHEMA s;", "CREATE SCHEMA s;", target, options),
    /unqualified/,
  );
  assert.deepEqual(closed, []);
});
test("verification rejects out-of-scope histories before provisioning", async () => {
  const { options, closed } = setup();
  for (const sql of [
    "CREATE TABLE s.t(id INT);",
    "CREATE TEMPORARY TABLE t(id INT);",
    "CREATE INDEX ix ON s.docs(id);",
    "ALTER TABLE docs SET SCHEMA other;",
    "CREATE EXTENSION vector;",
    "DROP TABLE docs;",
    "ALTER TABLE docs RENAME TO other.docs;",
  ]) {
    await assert.rejects(
      verifyMigration(before, before + sql, target, options),
      /unqualified|Expected/,
    );
  }
  assert.deepEqual(closed, []);
});
test("a missing target column or index fails even when both catalogs look identical", async () => {
  for (const ddl of [before, after]) {
    const x = setup();
    x.db.expected = x.make("expected", ddl);
    x.db.actual = x.make("actual", ddl);
    await assert.rejects(
      verifyMigration(
        before,
        before +
          "ALTER TABLE docs ADD COLUMN label TEXT; CREATE INDEX ix ON docs(label);",
        target,
        x.options,
      ),
      /Incomplete target/,
    );
  }
});
test("a visible target index can be independently verified", async () => {
  const x = setup(),
    ddl = after + "CREATE INDEX ix ON docs(label);";
  x.db.expected = x.make("expected", ddl);
  x.db.actual = x.make("actual", ddl);
  assert.equal(
    (await verifyMigration(before, ddl, target, x.options)).verifiedTables,
    1,
  );
});
test("rollback must restore the original catalog and optional data", async () => {
  const dst = after + "CREATE INDEX ix ON docs(label);";
  const callback = {
    seed: async () => {},
    check: async () => true,
    checkRestored: async () => true,
  };
  for (const failure of ["none", "catalog", "data", "no-data"]) {
    const x = setup();
    x.db.expected = x.make("expected", dst);
    let ddl = "";
    x.db.actual.execute = async (sql) => {
      if (sql.startsWith("DROP") && failure === "catalog") return;
      ddl = sql.startsWith("CREATE INDEX") ? dst : after;
    };
    x.db.actual.query = async () => [
      ddl
        ? { version: "19", name: "docs", ddl }
        : { version: "19", name: null },
    ];
    const result = verifyMigration(after, dst, target, {
      ...x.options,
      verifyRollback: true,
      data:
        failure === "no-data"
          ? undefined
          : { ...callback, checkRestored: async () => failure !== "data" },
    });
    if (failure === "catalog" || failure === "data")
      await assert.rejects(result, /Rollback/);
    else {
      const report = await result;
      assert.equal(report.rollbackChecked, true);
      assert.equal(report.restoredDataChecked, failure === "none");
    }
    assert.deepEqual(x.closed, ["expected", "actual"]);
  }
  await assert.rejects(
    verifyMigration(before, after, target, {
      ...setup().options,
      verifyRollback: true,
    }),
    /No automatic/,
  );
  await assert.rejects(
    verifyMigration(after, dst, target, { ...setup().options, data: callback }),
    /require verifyRollback/,
  );
});
