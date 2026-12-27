import { partitionCases } from "./mysql-partition-cases.js";
import assert from "node:assert/strict";
import {
  diffSchemas,
  runPreflight,
  MigrationReviewError,
} from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const db = connectSession(id, false, "ddl_test");
const opts = { structuredStatements: true, combineCompatibleAlters: true };
const table = (body, tail = "") =>
  "CREATE TABLE populated(" +
  body +
  ") ENGINE=InnoDB CHARSET=utf8mb4 " +
  tail +
  ";";
const cleanup = "DROP TABLE IF EXISTS populated";
async function seed(sql, values) {
  await db.execute(cleanup);
  await db.execute(sql);
  await db.execute("INSERT INTO populated VALUES " + values);
}
try {
  await db.execute("SET SESSION sql_mode='STRICT_ALL_TABLES'");
  for (const [a, b, values, code] of [
    ["v VARCHAR(100)", "v VARCHAR(50)", "(REPEAT('x',51))", 1406],
    ["v INT", "v INT, UNIQUE KEY uq(v)", "(3),(3)", 1062],
    ["v INT", "v INT NOT NULL", "(NULL)", 1138],
    [
      "v VARCHAR(20),PRIMARY KEY(v)",
      "v VARCHAR(20),PRIMARY KEY(v(2))",
      "('abc'),('abd')",
      1062,
    ],
  ]) {
    const source = table(a),
      desired = table(b);
    await seed(source, values);
    const report = await runPreflight(source, desired, target, db.query);
    assert.equal(report.status, "blocked", JSON.stringify(report));
    const plan = diffSchemas(source, desired, target, opts);
    const rows = await db.query("SELECT * FROM populated ORDER BY v");
    await assert.rejects(db.execute(plan.sql), new RegExp("ERROR " + code));
    assert.deepEqual(
      await db.query("SELECT * FROM populated ORDER BY v"),
      rows,
    );
  }
  const utf = table("v VARCHAR(20)");
  await seed(utf, "('😀')");
  const narrow = utf.replace("utf8mb4", "utf8mb3");
  const review = diffSchemas(utf, narrow, target, {
    ...opts,
    reviewOnly: true,
  });
  assert.equal(review.statements[0].reviewOnly, true);
  assert.equal(review.risk.dataLoss, true);
  // Exercise the rejected conversion only in this disposable strict session.
  await assert.rejects(db.execute(review.sql), /ERROR 1366/);
  assert.equal(
    (await db.query("SELECT HEX(v) AS h FROM populated"))[0].h,
    "F09F9880",
  );

  const gen = table("i INT,v INT AS (i+1) STORED");
  await seed(gen, "(7,DEFAULT)");
  await db.execute(diffSchemas(gen, gen.replace("+1", "+2"), target, opts).sql);
  assert.equal((await db.query("SELECT v FROM populated"))[0].v, "9");

  const partitioned = table(
    "i INT,k INT,PRIMARY KEY(i,k)",
    "PARTITION BY HASH(k) PARTITIONS 2",
  );
  await seed(partitioned, "(1,0),(2,1)");
  const simple = table("i INT,PRIMARY KEY(i)");
  const retention = diffSchemas(partitioned, simple, target, opts);
  assert.equal(retention.statements.length, 1);
  await db.execute(retention.sql);
  assert.deepEqual(
    (await db.query("SELECT i FROM populated ORDER BY i")).map((r) => r.i),
    ["1", "2"],
  );
  const actual = async () =>
    (await db.query("SHOW CREATE TABLE populated"))[0]["Create Table"] + ";";
  assert.doesNotMatch(await actual(), /PARTITION|\x60k\x60/);
  const adds = diffSchemas(
    simple,
    table("i INT, a INT,b INT,PRIMARY KEY(i)"),
    target,
    opts,
  );
  assert.equal(adds.statements.length, 1);
  await db.execute(adds.sql);

  for (const [partition, type, value] of partitionCases) {
    const desired = table(
      "id INT NOT NULL,c " + type + ",PRIMARY KEY(id,c)",
      "PARTITION BY " + partition,
    );
    await db.execute(cleanup);
    await db.execute(desired);
    const expected = await actual();
    await seed(table("id INT NOT NULL PRIMARY KEY"), "(1),(2)");
    const options = {
      ...opts,
      mysqlAlterIndexes: true,
      ignoreColumnOrder: true,
    };
    const migration = diffSchemas(await actual(), expected, target, options);
    for (const statement of migration.statements)
      await db.execute(statement.sql);
    assert.deepEqual(
      await db.query("SELECT id,c FROM populated ORDER BY id"),
      [
        { id: "1", c: value },
        { id: "2", c: value },
      ],
      partition,
    );
    assert.equal(
      diffSchemas(await actual(), expected, target, options).sql,
      "",
      partition,
    );
  }

  // Verify each statement against a populated table, including a switch
  // where neither primary key satisfies both partition expressions.
  const originalKeys = table(
    "id INT NOT NULL,c SMALLINT NOT NULL,PRIMARY KEY(id),UNIQUE KEY u(id)",
  );
  const firstLayout = table(
    "id INT NOT NULL,c INT NOT NULL,PRIMARY KEY(id,c),UNIQUE KEY u(id,c)",
    "PARTITION BY HASH(c) PARTITIONS 2",
  );
  const secondLayout = table(
    "id INT NOT NULL,d DATE NOT NULL DEFAULT '2024-01-01',PRIMARY KEY(id,d),UNIQUE KEY u(id,d)",
    "PARTITION BY HASH(DAYOFWEEK(d)) PARTITIONS 2",
  );
  for (const [start, values, goal] of [
    [originalKeys, "(1,0),(2,1)", firstLayout],
    [firstLayout, "(1,0),(2,1)", secondLayout],
    [
      secondLayout,
      "(1,DEFAULT),(2,DEFAULT)",
      table("id INT NOT NULL PRIMARY KEY"),
    ],
  ]) {
    await db.execute(cleanup);
    await db.execute(goal);
    const expected = await actual();
    await seed(start, values);
    const plan = diffSchemas(await actual(), expected, target, {
      ...opts,
      mysqlAlterIndexes: true,
    });
    for (const step of plan.statements) {
      await db.execute(step.sql);
      assert.deepEqual(await db.query("SELECT id FROM populated ORDER BY id"), [
        { id: "1" },
        { id: "2" },
      ]);
    }
    assert.equal(diffSchemas(await actual(), expected, target, opts).sql, "");
  }

  // Equal ids in different partitions conflict once k leaves the primary key.
  await seed(partitioned, "(1,0),(1,1)");
  const duplicates = await runPreflight(partitioned, simple, target, db.query);
  assert.equal(duplicates.status, "blocked", JSON.stringify(duplicates));
  await assert.rejects(db.execute(retention.sql), /ERROR 1062/);
  assert.deepEqual(await db.query("SELECT i,k FROM populated ORDER BY k"), [
    { i: "1", k: "0" },
    { i: "1", k: "1" },
  ]);

  // Use the server's own ADD PARTITION result as the expected schema.
  const list = table(
    "i INT PRIMARY KEY",
    "PARTITION BY LIST(i) (PARTITION p0 VALUES IN (0))",
  );
  await seed(list, "(0)");
  const original = await actual();
  await db.execute(
    "ALTER TABLE populated ADD PARTITION (PARTITION p1 VALUES IN (1))",
  );
  const expanded = await actual();
  await seed(list, "(0)");
  const expansion = diffSchemas(original, expanded, target, opts);
  assert.deepEqual(
    expansion.risk.changes.map((c) => c.object),
    ["partition"],
  );
  assert.match(expansion.sql, /ADD PARTITION/);
  assert.equal(expansion.risk.dataLoss, false);
  assert.equal(expansion.risk.requiresTableRebuild, false);
  await db.execute(expansion.sql);
  assert.deepEqual(await db.query("SELECT i FROM populated"), [{ i: "0" }]);
  assert.deepEqual(
    await db.query(
      "SELECT PARTITION_NAME AS part, PARTITION_DESCRIPTION AS val FROM information_schema.PARTITIONS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='populated' ORDER BY PARTITION_ORDINAL_POSITION",
    ),
    [
      { part: "p0", val: "0" },
      { part: "p1", val: "1" },
    ],
  );
  assert.equal(diffSchemas(await actual(), expanded, target, opts).sql, "");

  const snapshot = (sql) => ({
    ...target,
    format: "sql-ddl-kit-diff/v1",
    schema: "ddl_test",
    sql,
  });
  const compressed = table("i INT PRIMARY KEY", "KEY_BLOCK_SIZE=8");
  await seed(compressed, "(1)");
  const configured = snapshot(await actual());
  await db.execute("ALTER TABLE populated KEY_BLOCK_SIZE=0");
  const reset = snapshot(await actual());
  assert.doesNotMatch(reset.sql, /KEY_BLOCK_SIZE/);
  await seed(compressed, "(1)");
  const resetPlan = diffSchemas(configured, reset, target, opts);
  assert.match(resetPlan.sql, /KEY_BLOCK_SIZE=0/);
  await db.execute(resetPlan.sql);
  const observed = snapshot(await actual());
  assert.equal(diffSchemas(observed, reset, target, opts).sql, "");
  assert.equal(
    diffSchemas(
      observed,
      reset.sql.replace(/;$/, " KEY_BLOCK_SIZE=0;"),
      target,
      opts,
    ).sql,
    "",
  );

  await db.execute(cleanup);
  await db.execute(
    "CREATE TABLE sample_parent(id INT PRIMARY KEY) ENGINE=InnoDB",
  );
  try {
    const referenceSchema = snapshot(
      (await db.query("SHOW CREATE TABLE sample_parent"))[0]["Create Table"] +
        ";",
    );
    const child = table("i INT, FOREIGN KEY(i) REFERENCES sample_parent(id)");
    const plan = diffSchemas("", child, target, { ...opts, referenceSchema });
    assert.doesNotMatch(plan.sql, /CREATE TABLE .sample_parent/);
    await db.execute(plan.sql);
    await assert.rejects(
      db.execute("INSERT INTO populated VALUES (1)"),
      /ERROR 1452/,
    );
    await db.execute("INSERT INTO sample_parent VALUES (1)");
    await db.execute("INSERT INTO populated VALUES (1)");
    assert.throws(
      () =>
        diffSchemas("", child.replace("i INT", "i INT UNSIGNED"), target, {
          ...opts,
          referenceSchema,
        }),
      MigrationReviewError,
    );
  } finally {
    await db.execute(cleanup);
    await db.execute("DROP TABLE sample_parent");
  }

  // A failed second ALTER does not undo the first. Replan from live DDL.
  await seed(table("v INT"), "(1),(1)");
  const source = await actual();
  const desired = source.replace(
    ") ENGINE",
    ", extra INT, UNIQUE KEY uq(v)) ENGINE",
  );
  const plan = diffSchemas(source, desired, target, opts);
  assert.equal(plan.statements.length, 2);
  await db.execute(plan.statements[0].sql);
  await assert.rejects(db.execute(plan.statements[1].sql), /ERROR 1062/);
  await db.execute("UPDATE populated SET v=2 LIMIT 1");
  const retry = diffSchemas(await actual(), desired, target, opts);
  assert.equal(retry.statements.length, 1);
  await db.execute(retry.sql);
  assert.equal(
    diffSchemas(await actual(), desired, target, opts).identical,
    true,
  );
  console.log(version, "populated migration checks passed");
} finally {
  try {
    await db.execute(cleanup);
  } finally {
    await db.close();
  }
}
