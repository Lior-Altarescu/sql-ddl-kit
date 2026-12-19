import test from "node:test";
import assert from "node:assert/strict";
import { DDLKit } from "sql-ddl-kit";
import { diff, diffSchemas } from "sql-ddl-kit-diff";
for (const dialect of ["mysql", "postgresql"])
  test(dialect + " plugin reuses SQL or prepared inputs", () => {
    const kit = new DDLKit({ dialect }).use(diff);
    const a = "CREATE TABLE t(id INT PRIMARY KEY);",
      b = a + "CREATE INDEX ix ON t(id);";
    const before = kit.buildSchema(a),
      after = kit.buildSchema(b);
    const options = Object.freeze({ transaction: dialect === "postgresql" });
    const expected = diffSchemas(a, b, kit.config, options);
    for (const [left, right] of [
      [a, b],
      [before, after],
      [a, after],
      [before, b],
    ])
      assert.deepEqual(kit.diff(left, right, options), expected);
    assert.equal(kit.diff(before, before).identical, true);
    assert.throws(
      () => kit.diff(new DDLKit({ dialect }).buildSchema(a), b),
      /this DDLKit/,
    );
  });

test("removed options fail explicitly instead of silently changing the SQL", () => {
  const config = { dialect: "mysql", version: "9.7" };
  const kit = new DDLKit(config).use(diff);
  const a = "CREATE TABLE t(id INT PRIMARY KEY);";
  const b = a + "CREATE INDEX ix ON t(id);";
  for (const options of [
    { online: true },
    { online: false },
    { mysqlAlgorithm: "INSTANT" },
    { mysqlLock: "NONE" },
  ]) {
    assert.throws(() => kit.diff(a, b, options), /Removed diff option/);
    assert.throws(
      () => diffSchemas(a, b, config, options),
      /Removed diff option/,
    );
  }
});

test("historical index hints cannot change the generated SQL, rollback or risk", () => {
  for (const dialect of ["mysql", "postgresql"]) {
    const kit = new DDLKit({ dialect }).use(diff);
    const mysql = dialect === "mysql";
    const src =
      "CREATE TABLE t(id INT PRIMARY KEY, v INT)" +
      (mysql ? " ENGINE=InnoDB;" : ";");
    const plain = src + "CREATE INDEX ix ON t(v);";
    const history =
      src +
      (mysql
        ? "CREATE INDEX ix ON t(v) ALGORITHM=COPY LOCK=SHARED;"
        : "CREATE INDEX CONCURRENTLY ix ON t(v);");
    const result = kit.diff(kit.buildSchema(src), kit.buildSchema(history));
    assert.deepEqual(result, kit.diff(src, plain));
    assert.doesNotMatch(
      result.sql + result.rollbackSQL,
      /LOCK=|ALGORITHM|CONCURRENTLY/,
    );
    assert.equal(
      result.risk.changes[0].table_locks,
      mysql ? "none" : "writes_blocked",
    );
    assert.ok(kit.diff(plain, history).identical);
    if (mysql) {
      assert.deepEqual(
        kit.diff(
          src,
          src +
            "ALTER TABLE t ADD COLUMN age INT, ALGORITHM=COPY, LOCK=SHARED;",
        ),
        kit.diff(src, src + "ALTER TABLE t ADD COLUMN age INT;"),
      );
    }
  }
});
