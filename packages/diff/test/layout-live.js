import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
import { tour } from "./transition-fixtures.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const config = { dialect, version };
const db = connectSession(id, pg, "ddl_test");
const options = { transaction: pg };
const table = "CREATE TABLE buckets(id INT PRIMARY KEY, amount INT)";
const states = [];
if (pg) {
  for (const bound of [10, 20, 30, 40, 50])
    states.push(
      table +
        " PARTITION BY RANGE(id);CREATE TABLE lower_bucket PARTITION OF buckets FOR VALUES FROM (0) TO (" +
        bound +
        ");CREATE TABLE upper_bucket PARTITION OF buckets FOR VALUES FROM (" +
        bound +
        ") TO (100);",
    );
} else {
  for (const format of ["COMPACT", "DYNAMIC"])
    for (const comment of ["open", "closed"])
      for (const partition of [
        "",
        " PARTITION BY HASH(id) PARTITIONS 2",
        " PARTITION BY HASH(id) PARTITIONS 3",
        " PARTITION BY RANGE(id) (PARTITION p0 VALUES LESS THAN (10), PARTITION pm VALUES LESS THAN MAXVALUE)",
      ])
        states.push(
          table +
            " ENGINE=InnoDB ROW_FORMAT=" +
            format +
            " COMMENT='" +
            comment +
            "'" +
            partition +
            ";",
        );
}
const create = async (ddl) =>
  db.execute(
    "DROP TABLE IF EXISTS buckets;" +
      ddl +
      " INSERT INTO buckets VALUES(1,7),(93,11);",
  );
async function snapshot() {
  const catalog = await db.query(
    pg
      ? "SELECT relname,pg_get_expr(relpartbound,oid) AS bounds FROM pg_class WHERE oid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent='buckets'::regclass) ORDER BY relname"
      : "SELECT p.partition_name,p.partition_method,p.partition_expression,p.partition_description,t.create_options,t.table_comment FROM information_schema.partitions p JOIN information_schema.tables t USING(table_schema,table_name) WHERE p.table_schema=database() AND p.table_name='buckets' ORDER BY p.partition_ordinal_position",
  );
  const rows = await db.query(
    "SELECT id,amount" +
      (pg ? ", tableoid::regclass::text AS leaf" : "") +
      " FROM buckets ORDER BY id",
  );
  // TABLES.ROW_FORMAT can retain the old value after an in-place rebuild.
  // Compare the declared options and every actual InnoDB partition instead.
  const storage = pg
    ? []
    : await db.query(
        "SELECT name,row_format FROM information_schema.innodb_tables WHERE name='ddl_test/buckets' OR name LIKE 'ddl_test/buckets#%' ORDER BY name",
      );
  if (!pg) assert.equal(storage.length, catalog.length);
  return { catalog, rows, storage };
}
try {
  if (!pg) await db.execute("SET SESSION information_schema_stats_expiry=0");
  const expected = [];
  for (const ddl of states) {
    await create(ddl);
    expected.push(await snapshot());
  }
  assert.equal(
    new Set(expected.map((s) => JSON.stringify(s))).size,
    states.length,
  );
  const path = tour(states.length);
  await create(states[path[0]]);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i];
    const result = diffSchemas(states[a], states[b], config, options);
    assert.equal(result.identical, a === b);
    for (const risk of result.risk.changes) {
      if (risk.object === "partition") {
        assert.equal(risk.level, "critical");
        if (!pg) assert.equal(risk.algorithm, "COPY");
      } else if (!pg) assert.equal(risk.algorithm, "INPLACE");
    }
    if (result.sql) await db.execute(result.sql);
    assert.deepEqual(await snapshot(), expected[b], result.sql);
  }
  if (pg) {
    // A row that crosses the new boundary must cause an atomic failure.
    await create(states[0]);
    await db.execute("INSERT INTO buckets VALUES(15,8)");
    const before = await snapshot();
    await assert.rejects(
      db.execute(diffSchemas(states[0], states[1], config, options).sql),
      /partition constraint/,
    );
    await db.execute("ROLLBACK");
    assert.deepEqual(await snapshot(), before);
  } else {
    await create(states[0]);
    const storage = async () =>
      (
        await db.query(
          "SELECT TABLE_ID AS ident FROM information_schema.innodb_tables WHERE name='ddl_test/buckets'",
        )
      )[0].ident;
    const original = await storage();
    for (const option of ["COMMENT='audit'", "ROW_FORMAT=DYNAMIC"]) {
      await assert.rejects(
        db.execute("ALTER TABLE buckets " + option + ",ALGORITHM=INSTANT"),
        /ALGORITHM=INSTANT/,
      );
      await db.execute(
        "ALTER TABLE buckets " + option + ",ALGORITHM=INPLACE,LOCK=NONE",
      );
      assert.equal(
        (await storage()) === original,
        option.startsWith("COMMENT"),
      );
    }
    for (const change of [
      "PARTITION BY HASH(id) PARTITIONS 2",
      "REMOVE PARTITIONING",
    ]) {
      await assert.rejects(
        db.execute("ALTER TABLE buckets ALGORITHM=INPLACE " + change),
        /ALGORITHM=COPY/,
      );
      await db.execute("ALTER TABLE buckets " + change);
    }
  }
  console.log(
    dialect,
    version,
    states.length ** 2,
    "layout transitions and negative controls passed",
  );
} finally {
  await db.close();
}
