import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");
const table = (storage, field) => {
  const path = pg
    ? "meta->'items'->0->>'" + field + "'"
    : "meta->>'$.items[0]." + field + "'";
  return (
    "CREATE TABLE expr_rows(id INT PRIMARY KEY, meta " +
    (pg ? "JSONB" : "JSON") +
    ", label VARCHAR(60) GENERATED ALWAYS AS (lower(coalesce(" +
    path +
    ", 'missing'))) " +
    storage +
    ");" +
    (pg && storage === "virtual"
      ? ""
      : "CREATE INDEX expr_by_label ON expr_rows(label);")
  );
};
try {
  for (const storage of ["stored", "virtual"]) {
    const source = table(storage, "name"),
      desired = table(storage, "title");
    await db.execute(source);
    if (pg && storage === "virtual") {
      for (const suffix of [
        "(label)",
        "((lower(label)))",
        "(id) WHERE label IS NOT NULL",
      ]) {
        const index = "CREATE INDEX invalid_ix ON expr_rows" + suffix + ";";
        assert.throws(
          () => diffSchemas(source, source + index, target),
          /cannot index virtual/,
        );
        await assert.rejects(
          db.execute(index),
          /indexes on virtual generated columns/,
        );
      }
    }
    await db.execute(
      `INSERT INTO expr_rows(id,meta) VALUES(1,'{"items":[{"name":"OLD","title":"NEW"}]}'),(2,'{}'),(3,NULL);`,
    );
    for (const [a, b, first] of [
      [source, desired, "new"],
      [desired, source, "old"],
    ]) {
      const plan = diffSchemas(a, b, target);
      assert.ok(plan.sql);
      assert.equal(diffSchemas(a + plan.sql, b, target).identical, true);
      await db.execute(plan.sql);
      const labels = async () =>
        (await db.query("SELECT label FROM expr_rows ORDER BY id")).map(
          (r) => r.label,
        );
      assert.deepEqual(await labels(), [first, "missing", "missing"]);
      const rows = await db.query(
        `SELECT id FROM expr_rows WHERE label='${first}'`,
      );
      assert.deepEqual(
        rows.map((r) => Number(r.id)),
        [1],
      );
    }
    await db.execute("DROP TABLE expr_rows");
  }
  if (pg) {
    const hasVector =
      (
        await db.query(
          "SELECT name FROM pg_available_extensions WHERE name='vector'",
        )
      ).length > 0;
    const prefix = hasVector ? "CREATE EXTENSION IF NOT EXISTS vector;" : "";
    const source =
      prefix +
      "CREATE TYPE expr_state AS ENUM ('open','closed');CREATE DOMAIN expr_tag AS TEXT CHECK (VALUE <> '');CREATE TABLE expr_states(id INT PRIMARY KEY, state expr_state DEFAULT 'open', tag expr_tag);";
    const desired = source
      .replace("'open','closed'", "'draft','open','can''t','closed','done'")
      .replace("DEFAULT 'open'", "DEFAULT 'done'")
      .replace(
        "tag expr_tag",
        "tag expr_tag" +
          (hasVector ? ", embedding vector(3)" : ", revision INT DEFAULT 1"),
      );
    await db.execute(diffSchemas("", source, target).sql);
    await db.execute("INSERT INTO expr_states(id,tag) VALUES(1,'first')");
    const plan = diffSchemas(source, desired, target);
    await db.execute(plan.sql);
    await db.execute("INSERT INTO expr_states(id,tag) VALUES(2,'second')");
    assert.deepEqual(
      (await db.query("SELECT state FROM expr_states ORDER BY id")).map(
        (r) => r.state,
      ),
      ["open", "done"],
    );
    assert.deepEqual(
      (
        await db.query(
          "SELECT enumlabel FROM pg_enum WHERE enumtypid='expr_state'::regtype ORDER BY enumsortorder",
        )
      ).map((r) => r.enumlabel),
      ["draft", "open", "can't", "closed", "done"],
    );
    await assert.rejects(
      db.execute("INSERT INTO expr_states(id,tag) VALUES(3,'')"),
      /violates check constraint/,
    );
    if (hasVector) {
      await db.execute("UPDATE expr_states SET embedding='[1,2,3]' WHERE id=1");
      assert.equal(
        (
          await db.query(
            "SELECT vector_dims(embedding) AS n FROM expr_states WHERE id=1",
          )
        )[0].n,
        3,
      );
      await assert.rejects(
        db.execute("UPDATE expr_states SET embedding='[1,2]' WHERE id=1"),
        /expected 3 dimensions/,
      );
    }
    await db.execute(diffSchemas(desired, prefix, target).sql);
    console.log(
      dialect,
      version,
      "enum evolution and domain enforcement verified, pgvector",
      hasVector,
    );
  }
  console.log(
    dialect,
    version,
    "nested JSON indexed generated columns, NULL and missing values verified",
  );
} finally {
  await db.close();
}
