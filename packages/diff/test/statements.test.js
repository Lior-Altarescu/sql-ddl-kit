import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas, MigrationReviewError } from "../dist/index.js";

const mysql = { dialect: "mysql", version: "8.4" };
const table = (cols, tail = "") =>
  "CREATE TABLE trace(" + cols + ") ENGINE=InnoDB " + tail + ";";
const details = { structuredStatements: true };
const combine = { ...details, combineCompatibleAlters: true };
test("operational cost and possible data loss are independent", () => {
  const a = table("i INT", "ROW_FORMAT=COMPRESSED");
  const b = table("i INT,new_column INT NOT NULL", "ROW_FORMAT=COMPRESSED");
  const plan = diffSchemas(a, b, mysql, details);
  assert.deepEqual(plan.statements, [
    {
      sql: plan.sql,
      table: "trace",
      command: "ALTER",
      reviewOnly: false,
      changes: [{ kind: "add", object: "column", name: "new_column" }],
      risk: {
        level: "high",
        algorithm: "INPLACE",
        dataLoss: false,
        requiresManualReview: false,
        requiresTableRebuild: true,
        requiresExclusiveLock: false,
      },
    },
  ]);
  assert.equal(plan.risk.dataLoss, false);
  assert.equal(diffSchemas(b, a, mysql, details).risk.dataLoss, true);
  assert.deepEqual(diffSchemas(a, a, mysql, details).statements, []);
  const shrink = diffSchemas(
    table("v VARCHAR(100)"),
    table("v VARCHAR(50)"),
    { ...mysql, sqlMode: "STRICT_ALL_TABLES" },
    details,
  );
  assert.equal(shrink.risk.dataLoss, true);
  const expr = (i) => table("i INT,v INT AS (i+" + i + ") STORED");
  assert.equal(
    diffSchemas(expr(1), expr(2), mysql, details).risk.dataLoss,
    true,
  );
  assert.equal(
    diffSchemas(table("i INT"), table("i INT DEFAULT 1"), mysql, details).risk
      .dataLoss,
    false,
  );
  assert.equal(
    diffSchemas(
      "create table t(i int);",
      "create table t(i int,v int);",
      mysql,
      details,
    ).risk.requiresTableRebuild,
    null,
  );
});
for (const version of ["8.4", "9.7", "26.7", "26.10"]) {
  test("combine only eligible adjacent MySQL actions on " + version, () => {
    const mysql = { dialect: "mysql", version };
    const a = table(
      "i INT,k INT,PRIMARY KEY(i,k)",
      "PARTITION BY HASH(k) PARTITIONS 2",
    );
    const b = table("i INT,PRIMARY KEY(i)");
    const separate = diffSchemas(a, b, mysql, {
      ...details,
      combineCompatibleAlters: false,
    });
    assert.equal(separate.statements.length, 3);
    assert.equal(separate.statements[0].risk.dataLoss, false);
    const plan = diffSchemas(a, b, mysql, details);
    assert.equal(plan.statements.length, 1);
    assert.equal(plan.statements[0].changes.length, 4);
    assert.match(
      plan.sql,
      /DROP PRIMARY KEY, ADD PRIMARY KEY .* DROP COLUMN .* REMOVE PARTITIONING;/,
    );
    assert.equal(plan.risk.dataLoss, true);
    assert.equal(plan.risk.algorithm, null);
    const start = table("i INT"),
      end = table("i INT,b INT,c INT NOT NULL");
    const grouped = diffSchemas(start, end, mysql, details);
    assert.equal(grouped.statements.length, 1);
    assert.deepEqual(
      grouped.statements[0].changes.map((c) => c.name),
      ["b", "c"],
    );
    assert.equal(diffSchemas(start, end, mysql).sql, grouped.sql);
    assert.equal(diffSchemas(start, end, mysql, combine).sql, grouped.sql);
    assert.equal(
      diffSchemas(start, end, mysql, {
        ...details,
        combineCompatibleAlters: false,
      }).statements.length,
      2,
    );
    const catalog = table("i INT,b INT DEFAULT NULL,c INT DEFAULT NULL");
    assert.equal(
      diffSchemas(start, catalog, mysql, combine).statements.length,
      1,
    );
    const multi = diffSchemas(
      start,
      end.replace("b INT", "b VARCHAR(10) DEFAULT 'a;b'"),
      mysql,
      details,
    );
    assert.equal(multi.statements.length, 2);
    assert.equal(multi.statements.map((s) => s.sql).join("\n"), multi.sql);
    assert.deepEqual(
      multi.statements.map((s) => s.changes[0].name),
      ["b", "c"],
    );
    const rename = diffSchemas(start, table("j INT,b INT"), mysql, {
      ...combine,
      renames: [{ object: "column", table: ["trace"], from: "i", to: "j" }],
    });
    assert.equal(rename.statements[0].changes[0].kind, "rename");
    assert.equal(rename.statements[1].changes[0].kind, "add");
  });
}
test("typed review blockers and propagated review status", () => {
  const a = table("v VARCHAR(10)", "CHARSET=utf8mb4");
  const b = a.replace("mb4", "mb3") + "CREATE TABLE other(i INT);";
  assert.throws(
    () => diffSchemas(a, b, mysql),
    (e) =>
      e instanceof MigrationReviewError &&
      e.code === "MYSQL_CHARSET_DOWNGRADE" &&
      e.table === "trace" &&
      e.reviewAvailable,
  );
  assert.throws(
    () => diffSchemas(a, b.replace("utf8mb3", "latin1"), mysql),
    (e) => e.code === "MANUAL_REVIEW_REQUIRED" && !e.reviewAvailable,
  );
  const result = diffSchemas(a, b, mysql, { ...details, reviewOnly: true });
  assert.equal(result.statements.length, 2);
  assert.ok(
    result.statements.every((s) => s.reviewOnly && s.risk.requiresManualReview),
  );
  assert.equal(result.risk.dataLoss, true);
  const gen = table("i INT, g INT AS (i+1) STORED", "CHARSET=utf8mb3");
  assert.throws(
    () =>
      diffSchemas(gen, gen.replace("mb3", "mb4 COLLATE=utf8mb4_bin"), mysql),
    (e) => e.code === "MYSQL_ENCODING_ATTRIBUTES" && e.reviewAvailable,
  );
});
test("corrective nullability statements retain their identity after dropping a key", () => {
  const result = diffSchemas(
    table("i INT PRIMARY KEY,b INT"),
    table("i INT,b INT"),
    mysql,
    details,
  );
  const modify = result.statements[1];
  assert.equal(modify.table, "trace");
  assert.equal(modify.changes[0].name, "i");
  assert.equal(modify.risk.requiresManualReview, true);
  assert.equal(result.risk.requiresManualReview, true);
});
