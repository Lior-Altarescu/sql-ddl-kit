import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
const pg = { dialect: "postgresql", version: "18" };
const simple = 'CREATE TABLE app."$overlap$"(slot tsrange);';
const exclusion = simple.replace(
  "tsrange",
  "tsrange, EXCLUDE USING gist (slot WITH &&)",
);
test("GiST overlap additions lock for validation and removals resolve the exact constraint", () => {
  const result = diffSchemas(simple, exclusion, pg);
  assert.equal(result.risk.level, "high");
  assert.equal(result.risk.changes[0].table_locks, "reads_and_writes_blocked");
  assert.equal("lock_mode" in result.risk.changes[0], false);
  assert.match(
    result.sql,
    /^BEGIN;[\s\S]+ADD EXCLUDE USING gist \("slot" WITH &&\);\nCOMMIT;/,
  );
  const reverse = diffSchemas(exclusion, simple, pg);
  assert.equal(reverse.risk.level, "critical");
  assert.match(reverse.sql, /DO \$xoverlap\$/);
  assert.match(reverse.sql, /INTO STRICT/);
  assert.equal(diffSchemas(exclusion, exclusion, pg).identical, true);
  for (const invalid of [
    exclusion.replace("gist", "btree"),
    exclusion.replace("&&", "="),
    exclusion.replace("WITH", ""),
  ])
    assert.throws(() => diffSchemas(simple, invalid, pg), /manual review/);
});
test("deferred primary keys adopted from indexes retain their timing", () => {
  const table = "CREATE TABLE t(id int);";
  const ddl =
    table +
    "CREATE UNIQUE INDEX pk ON t(id); ALTER TABLE t ADD CONSTRAINT pk PRIMARY KEY USING INDEX pk DEFERRABLE INITIALLY DEFERRED;";
  const result = diffSchemas(table, ddl, pg);
  assert.match(result.sql, /PRIMARY KEY .*DEFERRABLE INITIALLY DEFERRED/);
  assert.ok(diffSchemas(table + result.sql, ddl, pg).identical);
  assert.throws(
    () => diffSchemas(table, ddl.replace("DEFERRABLE", "NOT DEFERRABLE"), pg),
    /cannot be deferred/,
  );
});
test("middle column insert only rearranges explicitly selected unchanged trailing columns under an exclusive lock", () => {
  const a = 'CREATE TABLE "a$check$"(x int,y int,z int);',
    b = a.replace("y int", "new_col text,y int");
  const options = {
    transaction: true,
    reorderNullColumns: [{ table: ["a$check$"], columns: ["y", "z"] }],
  };
  const result = diffSchemas(a, b, pg, options);
  const drops = result.risk.changes.filter((c) => c.kind === "drop");
  assert.equal(drops.length, 2);
  for (const change of drops) {
    assert.equal(change.table_locks, "reads_and_writes_blocked");
    assert.equal("lock_mode" in change, false);
  }
  assert.match(result.sql, /DO \$xcheck\$/);
  assert.match(
    result.sql,
    /"y" IS DISTINCT FROM NULL OR "z" IS DISTINCT FROM NULL/,
  );
  assert.equal(result.risk.level, "critical");
  assert.equal(result.rollbackSQL, null);
  assert.throws(() => diffSchemas(a, b, pg), /column order/);
  assert.throws(
    () =>
      diffSchemas(a, b, pg, { ...options, rebuildEmptyTables: [["a$check$"]] }),
    /manual review/,
  );
  assert.throws(() => diffSchemas(a, a, pg, options), /inserted columns/);
  assert.throws(
    () => diffSchemas(a, b.replace("z int", "z bigint"), pg, options),
    /unchanged/,
  );
  assert.throws(
    () =>
      diffSchemas(a, b, pg, {
        ...options,
        reorderNullColumns: [{ table: ["a$check$"], columns: ["x"] }],
      }),
    /unchanged/,
  );
  assert.throws(
    () => diffSchemas(a + 'CREATE INDEX idx ON "a$check$"(z);', b, pg, options),
    /unindexed/,
  );
});
