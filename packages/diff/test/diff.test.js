import test from "node:test";
import assert from "node:assert/strict";
import { compareSchemas, compareTables } from "../dist/analysis.js";
import { buildSchema } from "sql-ddl-kit";
for (const dialect of ["mysql", "postgresql"]) {
  const target = { dialect };
  const base = "CREATE TABLE recs(id int primary key,title VARCHAR(40))";
  const next =
    base +
    ";ALTER TABLE recs ADD COLUMN flag int; CREATE INDEX by_flag ON recs(flag)";
  const compact = (changes) =>
    changes.map(({ object, kind, name }) => [object, kind, name]);
  test(dialect + " compares migrations by final state", () => {
    assert.deepEqual(compact(compareSchemas(base, next, target)), [
      ["column", "add", ["flag"]],
      ["index", "add", ["by_flag"]],
    ]);
    assert.deepEqual(compact(compareSchemas(next, base, target)), [
      ["index", "drop", ["by_flag"]],
      ["column", "drop", ["flag"]],
    ]);
    assert.deepEqual(
      compareSchemas(
        base,
        "  CREATE TABLE recs( id INT primary key, title varchar(40) );",
        target,
      ),
      [],
    );
    assert.deepEqual(
      compareSchemas(
        base,
        base +
          ";ALTER TABLE recs ADD COLUMN flag int;ALTER TABLE recs DROP COLUMN flag",
        target,
      ),
      [],
    );
  });
  test(dialect + " reports changed definitions and index targets", () => {
    assert.deepEqual(
      compact(
        compareSchemas(
          next,
          next.replace("40", "80").replace("recs(flag)", "recs(id)"),
          target,
        ),
      ),
      [
        ["column", "alter", ["title"]],
        ["index", "alter", ["by_flag"]],
      ],
    );
    const a = buildSchema(base, target),
      b = buildSchema("", target);
    assert.equal(compareTables(a, b)[0].kind, "drop");
    assert.equal(compareTables(b, a)[0].kind, "add");
    assert.throws(
      () => compareTables({ ...a, tables: a.tables.concat(a.tables) }, b),
      /Ambiguous/,
    );
  });
}
test("table constraints and generated expressions retain significant changes", () => {
  const target = { dialect: "postgresql" };
  const sql =
    "create table t(x int, total int generated always as (x + 1) stored, check(x > 0))";
  assert.deepEqual(
    compareSchemas(sql, sql.replace("x + 1", "x+1"), target),
    [],
  );
  assert.deepEqual(
    compareSchemas(
      sql,
      sql.replace("x + 1", "x + 2").replace("x > 0", "x > 1"),
      target,
    ).map((c) => c.object),
    ["constraint", "constraint", "column"],
  );
  const db = buildSchema(sql, target);
  assert.throws(
    () => compareTables(db, { ...db, tables: db.tables.concat(db.tables) }),
    /Ambiguous/,
  );
});

import { diffSchemas } from "sql-ddl-kit-diff";
for (const target of [
  { dialect: "mysql", version: "9.7" },
  { dialect: "postgresql", version: "19" },
]) {
  test(target.dialect + " diff includes replayable commands", () => {
    const mysql = target.dialect === "mysql";
    const source =
      "CREATE TABLE nodes(id INT PRIMARY KEY,email VARCHAR(255))" +
      (mysql ? " ENGINE=InnoDB" : "") +
      ";";
    const desired = source.replace("255", "50");
    const { sql, risk: assessment } = diffSchemas(source, desired, target);
    assert.equal(
      sql,
      mysql
        ? "ALTER TABLE `nodes` MODIFY COLUMN `email` VARCHAR(50);"
        : 'ALTER TABLE "nodes" ALTER COLUMN "email" TYPE VARCHAR(50);',
    );
    assert.equal(diffSchemas(source + sql, desired, target).sql, "");
    assert.equal(assessment.changes.length, 1);
    const { risk } = compareSchemas(source, desired, target)[0];
    if (mysql) assert.equal(risk.algorithm, "COPY");
    else assert.equal(risk.table_rewrite, true);
    assert.ok(!((mysql ? "table_rewrite" : "algorithm") in risk));
    const indexed =
      source +
      "ALTER TABLE nodes ADD COLUMN active INT;CREATE INDEX by_active ON nodes(active);";
    assert.match(
      diffSchemas(source, indexed, target).sql,
      /^ALTER TABLE .*ADD COLUMN .*;\nCREATE INDEX /,
    );
    assert.match(
      diffSchemas(indexed, source, target).sql,
      /^DROP INDEX .*;\nALTER TABLE .*DROP COLUMN /,
    );
  });
}
