import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "../dist/index.js";

const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
const base = "CREATE TABLE t(id INT PRIMARY KEY);";
test("MySQL algorithm and lock controls round-trip without altering the stored schema", () => {
  const inputs = [
    "ALTER TABLE t ALGORITHM instant, ADD COLUMN v INT, LOCK DEFAULT",
    "ALTER TABLE t COMMENT='demo', MODIFY v INT NULL, ALGORITHM=COPY, LOCK=SHARED",
    "CREATE INDEX ix ON t(v) LOCK NONE ALGORITHM=INPLACE",
    "DROP INDEX ix ON t ALGORITHM DEFAULT LOCK EXCLUSIVE",
    "ALTER TABLE t DROP COLUMN v, ALGORITHM=INSTANT",
  ];
  const statements = parse(inputs.join(";"), mysql);
  const sql = generate(statements, mysql);
  assert.deepEqual(
    parse(sql, mysql).map(({ algorithm, lock }) => [algorithm, lock]),
    [
      ["INSTANT", "DEFAULT"],
      ["COPY", "SHARED"],
      ["INPLACE", "NONE"],
      ["DEFAULT", "EXCLUSIVE"],
      ["INSTANT", undefined],
    ],
  );
  assert.equal(buildSchema(base + sql, mysql).tables[0].columns.length, 1);
  const created = buildSchema(base + inputs.slice(0, 3).join(";"), mysql);
  assert.deepEqual(created.tables[0].options, { COMMENT: "'demo'" });
  assert.equal("algorithm" in created.indexes[0], false);
  assert.equal("lock" in created.indexes[0], false);
});
test("PostgreSQL concurrent index flags are statement-only", () => {
  const create = "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ix ON t(id);";
  const sql = generate(
    parse(create + "DROP INDEX CONCURRENTLY IF EXISTS ix;", pg),
    pg,
  );
  assert.deepEqual(
    parse(sql, pg).map((s) => s.concurrently),
    [true, true],
  );
  assert.equal(
    "concurrently" in buildSchema(base + create, pg).indexes[0],
    false,
  );
  assert.equal(buildSchema(base + sql, pg).indexes.length, 0);
});
test("reject malformed and cross-dialect DDL controls", () => {
  for (const suffix of [
    "LOCK=BAD",
    "ALGORITHM=",
    "LOCK NONE, LOCK NONE",
    "ALGORITHM=INSTANT, ALGORITHM=INPLACE",
    "LOCK=NONE ALGORITHM=DEFAULT",
  ])
    assert.throws(() => parse("ALTER TABLE t ADD v INT, " + suffix, mysql));
  for (const sql of [
    "CREATE INDEX ix ON t(id) LOCK NONE LOCK EXCLUSIVE",
    "DROP INDEX ix ON t ALGORITHM=INPLACE ALGORITHM=COPY",
    "CREATE INDEX CONCURRENTLY ix ON t(id)",
  ])
    assert.throws(() => parse(sql, mysql));
  for (const sql of [
    "ALTER TABLE t DROP COLUMN id, LOCK=DEFAULT",
    "CREATE INDEX ix ON t(id) ALGORITHM=INPLACE",
    "DROP INDEX ix LOCK SHARED",
  ])
    assert.throws(() => parse(sql, pg));
});
