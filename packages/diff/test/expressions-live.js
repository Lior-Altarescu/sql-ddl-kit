import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";
import { sampleTable } from "./expression-fixtures.js";
const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");
const storageId = async () =>
  String(
    (
      await db.query(
        pg
          ? "SELECT pg_relation_filenode('expr_samples') AS id"
          : "SELECT TABLE_ID AS id FROM information_schema.INNODB_TABLES WHERE NAME='ddl_test/expr_samples'",
      )
    )[0].id,
  );
try {
  for (const storage of ["stored", "virtual"]) {
    const source = sampleTable(pg, storage, "price+tax");
    const desired = sampleTable(pg, storage, "(price+coalesce(tax,0))*2");
    const plan = diffSchemas(source, desired, target);
    const risk = plan.risk.changes[0];
    await db.execute(source);
    await db.execute(
      "INSERT INTO expr_samples(id,price,tax) VALUES (1,10,2),(2,10,NULL)",
    );
    const before = await storageId();
    if (!pg) {
      assert.equal(risk.algorithm, "COPY");
      await assert.rejects(
        db.execute(
          plan.sql.replace(
            new RegExp(storage, "i"),
            storage === "stored" ? "virtual" : "stored",
          ),
        ),
        /ERROR 3106/,
      );
      await assert.rejects(
        db.execute(plan.sql.replace(/;$/, ", ALGORITHM=INPLACE")),
        /ALGORITHM=INPLACE is not supported.*COPY/,
      );
    }
    await db.execute(plan.sql);
    assert.equal(
      (await storageId()) !== before,
      pg ? risk.table_rewrite : true,
    );
    assert.deepEqual(
      (await db.query("SELECT total FROM expr_samples ORDER BY id")).map((r) =>
        Number(r.total),
      ),
      [24, 20],
    );
    await db.execute("DROP TABLE expr_samples");
  }
  console.log(
    dialect,
    version,
    "stored and virtual expression rewrites matched storage and values",
  );
} finally {
  await db.close();
}
