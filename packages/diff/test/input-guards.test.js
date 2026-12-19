import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";
const pg = { dialect: "postgresql", version: "18" };
const my = { dialect: "mysql", version: "9.7" };
const table = "CREATE TABLE t(id INT, v TEXT, b BOOLEAN);";

test("MySQL rejects MariaDB-only temporal definitions and collation names on either side", () => {
  for (const ddl of [
    "CREATE TABLE t(id int) WITH SYSTEM VERSIONING",
    "CREATE TABLE t(a DATE, b DATE, PERIOD FOR valid(a,b))",
  ])
    assert.throws(() => diffSchemas("", ddl, my), /MariaDB temporal/);
  for (const ddl of [
    "CREATE TABLE t(id varchar(10) COLLATE uca1400_as_ci)",
    "CREATE TABLE t(id int) COLLATE = `utf8mb4_uca1400_ai_ci`",
  ])
    assert.throws(() => diffSchemas(ddl, "", my), /MariaDB UCA/);
  const safe =
    "CREATE TABLE t(period int, system int,v varchar(80) COLLATE utf8mb4_bin DEFAULT 'SYSTEM VERSIONING') /* COLLATE uca1400_as_ci */;";
  assert.equal(diffSchemas(safe, safe, my).identical, true);
  assert.equal(diffSchemas(table, table, my).identical, true);
  assert.throws(
    () => diffSchemas(table, table, my, { ignoreSourceInserts: true }),
    /PostgreSQL source SQL/,
  );
});

test("PostgreSQL ignores source dump literal rows without leaking values into the plan", () => {
  const seeded =
    table +
    `INSERT INTO public."t"(id,v,b) VALUES (1,'a; INSERT',true),(2,null,FALSE);
  INSERT INTO t VALUES(3,'hidden',null)`;
  assert.equal(
    diffSchemas(seeded, table, pg, { ignoreSourceInserts: true }).identical,
    true,
  );
  const plan = diffSchemas(
    seeded,
    table + "ALTER TABLE t ADD COLUMN other int;",
    pg,
    { ignoreSourceInserts: true },
  );
  assert.match(plan.sql, /ADD COLUMN/);
  assert.doesNotMatch(JSON.stringify(plan), /hidden|INSERT/i);
  assert.throws(() =>
    diffSchemas(table, seeded, pg, { ignoreSourceInserts: true }),
  );
});
test("PostgreSQL rejects executable or malformed INSERT clauses", () => {
  for (const clause of [
    "INTO t SELECT 1",
    "INTO t VALUES (now())",
    "INTO t VALUES (1) RETURNING *",
    "INTO t VALUES (1) ON CONFLICT DO NOTHING",
    "INTO t VALUES (1 + 2)",
    "INTO t VALUES (",
    "INTO t () VALUES (1)",
    "INTO 't' VALUES (1)",
    "t VALUES (1)",
  ])
    assert.throws(
      () =>
        diffSchemas(table + "INSERT " + clause, table, pg, {
          ignoreSourceInserts: true,
        }),
      /literal source INSERT/,
    );
});
