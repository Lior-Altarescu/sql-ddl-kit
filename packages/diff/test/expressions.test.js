import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { sampleTable } from "./expression-fixtures.js";

for (const dialect of ["mysql", "postgresql"]) {
  const pg = dialect === "postgresql";
  const target = { dialect };
  test(
    dialect +
      " ignores redundant expression parentheses and normalizes CASE branches",
    () => {
      const compare = (x, y) =>
        diffSchemas(
          sampleTable(pg, "stored", x),
          sampleTable(pg, "stored", y),
          target,
        );
      for (const [a, b] of [
        ["price + tax", "(price) + (tax)"],
        [
          "CASE WHEN tax != 0 THEN price ELSE 0 END",
          "case when (tax <> 0) then (price) else (0) end",
        ],
        [
          "case (price) when (1) then tax end",
          "case price when 1 then tax end",
        ],
        ["coalesce((price+tax),0)", "coalesce(price+tax,(0))"],
      ])
        assert.equal(compare(a, b).identical, true, a);
      assert.equal(compare("price+tax*2", "(price+tax)*2").identical, false);
    },
  );
  for (const storage of ["stored", "virtual"])
    test(
      dialect +
        " changed " +
        storage +
        " expression keeps precedence and predicts rewrite",
      () => {
        const source = sampleTable(pg, storage, "price+tax");
        const desired = sampleTable(pg, storage, "(price+coalesce(tax,0))*2");
        const plan = diffSchemas(source, desired, target);
        assert.equal(plan.risk.level, "high");
        assert.equal(plan.rollbackSQL, null);
        const risk = plan.risk.changes[0];
        assert.equal(
          risk.table_locks,
          pg ? "reads_and_writes_blocked" : "writes_blocked",
        );
        if (pg) {
          assert.match(plan.sql, /SET EXPRESSION AS/i);
          assert.equal(risk.table_rewrite, storage === "stored");
        } else assert.equal(risk.algorithm, "COPY");
        assert.equal(
          diffSchemas(source + plan.sql, desired, target).identical,
          true,
        );
      },
    );
}
test("PostgreSQL subscript groups affect array slicing", () => {
  const target = { dialect: "postgresql" };
  const table = (expr) =>
    "create table t(a int[], check(" + expr + " is not null))";
  assert.equal(
    diffSchemas(table("a[(1)]"), table("a[1]"), target).identical,
    true,
  );
  const gen = (expr) =>
    "create table t(a int[],n boolean generated always as (" +
    expr +
    " is not null) stored)";
  assert.equal(
    diffSchemas(gen("(a[1:2])[1]"), gen("a[1:2][1]"), target).identical,
    false,
  );
});
test("MySQL guards storage transitions and replacement of ordinary data", () => {
  const target = { dialect: "mysql" };
  const stored = sampleTable(false, "stored", "price+tax"),
    virtual = sampleTable(false, "virtual", "price+tax");
  const ordinary = stored.replace(/ GENERATED.*stored/, "");
  assert.throws(() => diffSchemas(stored, virtual, target), /virtual column/);
  assert.throws(() => diffSchemas(virtual, ordinary, target), /virtual column/);
  assert.equal(diffSchemas(ordinary, stored, target).risk.level, "critical");
  assert.equal(
    diffSchemas(stored, ordinary, target).risk.changes[0].algorithm,
    "COPY",
  );
});

test("PostgreSQL virtual columns cannot contribute to index keys, expressions or predicates", () => {
  const pg = { dialect: "postgresql" };
  const ddl = sampleTable(true, "virtual", "price+tax");
  for (const suffix of [
    "(total)",
    "((abs(total)))",
    "(price) WHERE total > 0",
  ]) {
    const index = "CREATE INDEX idx ON expr_samples" + suffix + ";";
    assert.throws(
      () => diffSchemas(ddl, ddl + index, pg),
      /cannot index virtual generated column total/,
    );
  }
  for (const key of ["UNIQUE", "PRIMARY KEY"])
    assert.throws(
      () =>
        diffSchemas(
          "",
          "CREATE TABLE t(x int, y INT GENERATED ALWAYS AS (x+1) VIRTUAL " +
            key +
            ");",
          pg,
        ),
      /cannot index virtual/,
    );
  assert.match(
    diffSchemas(
      ddl,
      ddl + "CREATE INDEX idx ON expr_samples(price) WHERE tax > 0;",
      pg,
    ).sql,
    /CREATE INDEX/,
  );
});

for (const dialect of ["mysql", "postgresql"]) {
  test(
    dialect +
      " preserves functional indexes and CHECKs across equivalent expressions",
    () => {
      const table = (x) =>
        "CREATE TABLE t(x INT, y INT, CONSTRAINT ck CHECK(" +
        x +
        ">0));CREATE INDEX ix ON t((" +
        x +
        "));";
      const a = table("ABS(x) + coalesce(y,0)");
      const b = table("abs((x)) + COALESCE((y),(0))");
      const config = { dialect };
      assert.equal(diffSchemas(a, b, config).identical, true);
      const change = diffSchemas(a, table("abs(x + coalesce(y,0))"), config);
      assert.match(change.sql, /CREATE INDEX/);
      assert.match(change.sql, /CHECK/);
    },
  );
}
test("PostgreSQL preserves quoted routine names and detects changes to partial predicates", () => {
  const config = { dialect: "postgresql" };
  const prefix = "CREATE TABLE t(x INT);CREATE INDEX ix ON t((abs(x))) WHERE ";
  const source = prefix + "x != 1";
  assert.equal(
    diffSchemas(source, prefix + "((x) <> (1))", config).identical,
    true,
  );
  assert.match(diffSchemas(source, prefix + "x <> 2", config).sql, /WHERE/);
  assert.equal(
    diffSchemas(source, source.replace("abs", '"ABS"'), config).identical,
    false,
  );
});
