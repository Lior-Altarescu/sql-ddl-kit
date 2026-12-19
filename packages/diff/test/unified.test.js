import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "sql-ddl-kit-diff";
for (const pg of [false, true]) {
  const target = pg
    ? { dialect: "postgresql", version: "18" }
    : { dialect: "mysql", version: "9.7" };
  const source = pg
    ? "CREATE TABLE key_test(id INT PRIMARY KEY,v TEXT)"
    : "CREATE TABLE key_test(id INT AUTO_INCREMENT PRIMARY KEY,v INT)";
  const desired = pg
    ? "CREATE TABLE key_test(id INT PRIMARY KEY,v INT)"
    : "CREATE TABLE key_test(id INT AUTO_INCREMENT,v INT,PRIMARY KEY(id,v))";

  test(target.dialect + " returns SQL, risk and rollback together", () => {
    const diff = diffSchemas(source, desired, target);
    assert.match(
      diff.sql,
      pg ? /USING CAST\("v" AS INT\)/ : /DROP PRIMARY KEY, ADD PRIMARY KEY/,
    );
    assert.equal(diff.risk.level, "high");
    for (const change of diff.risk.changes) {
      assert.ok(!("before" in change || "after" in change));
      if (pg) assert.equal(change.table_rewrite, true);
    }
    assert.equal(diff.rollbackSQL, null);
    assert.ok(diff.rollbackReason);
    const empty = diffSchemas(source, source, target);
    assert.equal(empty.sql, "");
    assert.equal(empty.risk.level, null);
    assert.deepEqual(empty.risk.changes, []);
    assert.equal(empty.rollbackSQL, "");
  });
}
