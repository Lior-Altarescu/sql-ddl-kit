import assert from "node:assert/strict";
import { connectSession } from "./session.js";
import {
  readRiskContext,
  compareSchemas,
  previewDDL,
} from "../dist/analysis.js";
const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "mysql");
const db = connectSession(id, false, "ddl_test");
const target = { dialect, version };
const table = (definition, format = "DYNAMIC") =>
  "CREATE TABLE cost_probe(id INT PRIMARY KEY, " +
  definition +
  ") ENGINE=InnoDB ROW_FORMAT=" +
  format +
  ";";
const sql = (a, b) => previewDDL(a, b, target);
const storage = async () =>
  String(
    (
      await db.query(
        "SELECT TABLE_ID AS id FROM information_schema.INNODB_TABLES WHERE NAME='ddl_test/cost_probe'",
      )
    )[0].id,
  );
const value = async () => (await db.query("SELECT v FROM cost_probe"))[0].v;
try {
  for (const [charset, width, next, rebuild, changeDefault] of [
    ["binary", 254, 255, false],
    ["binary", 255, 256, true],
    ["binary", 256, 300, false],
    ["latin1", 254, 255, false],
    ["latin1", 255, 256, true],
    ["utf8mb4", 63, 64, true],
    ["utf8mb4", 64, 80, false],
    ["utf8mb4", 63, 64, true, true],
    ["utf8mb4", 64, 65, false, true],
  ]) {
    const column = (n) =>
      charset === "binary"
        ? table("v VARBINARY(" + n + ")")
        : table(
            "v VARCHAR(" +
              n +
              ") CHARACTER SET " +
              charset +
              (changeDefault
                ? n === width
                  ? " DEFAULT 'old'"
                  : " DEFAULT 'new'"
                : ""),
          );
    const a = column(width),
      b = column(next);
    await db.execute(a);
    await db.execute("INSERT INTO cost_probe VALUES(1,'chosen')");
    const old = await storage();
    await db.execute(sql(a, b));
    assert.equal((await storage()) !== old, rebuild, charset + width);
    assert.equal(await value(), "chosen");
    const { risk } = compareSchemas(a, b, target)[0];
    assert.equal("lock_mode" in risk, false);
    assert.equal(risk.algorithm, rebuild ? "COPY" : "INPLACE");
    assert.equal(risk.table_locks, rebuild ? "writes_blocked" : "none");
    await db.execute("DROP TABLE cost_probe");
    // Probe capabilities separately so the first run still exercises default DDL.
    await db.execute(a);
    const online =
      sql(a, b).trim().replace(/;$/, "") + ", ALGORITHM=INPLACE, LOCK=NONE";
    if (rebuild) await assert.rejects(db.execute(online), /1846|1845/);
    else await db.execute(online);
    await db.execute("DROP TABLE cost_probe");
  }
  for (const format of ["DYNAMIC", "COMPRESSED"]) {
    const a = table("v INT", format),
      b = a.replace(", v INT", "");
    await db.execute(a);
    await db.execute("INSERT INTO cost_probe VALUES(1,42)");
    const old = await storage();
    await db.execute(sql(a, b));
    assert.equal((await storage()) !== old, format === "COMPRESSED");
    const risk = compareSchemas(a, b, target)[0].risk;
    assert.equal(risk.level, "critical");
    assert.equal(
      risk.algorithm,
      format === "COMPRESSED" ? "INPLACE" : "INSTANT",
    );
    await db.execute("DROP TABLE cost_probe");
  }
  const a = table("v VARCHAR(20)"),
    b = table("v VARCHAR(3)");
  await db.execute(a);
  await db.execute("INSERT INTO cost_probe VALUES(1,'abcdef')");
  const old = await storage();
  for (const mode of [
    "STRICT_TRANS_TABLES",
    "STRICT_ALL_TABLES",
    "TRADITIONAL",
    "",
  ]) {
    await db.execute("SET SESSION sql_mode='" + mode + "'");
    const session = await readRiskContext(target, db.query);
    const { risk } = compareSchemas(a, b, session.target, session.options)[0];
    assert.equal(risk.level, mode ? "high" : "critical");
    if (mode) {
      await assert.rejects(db.execute(sql(a, b)), /1265|1406/);
      assert.equal(await value(), "abcdef");
      assert.equal(await storage(), old);
    } else {
      await db.execute(sql(a, b));
      assert.equal(await value(), "abc");
      assert.notEqual(await storage(), old);
    }
  }
  await db.execute("DROP TABLE cost_probe");
  const legacy = a.replace("ENGINE=InnoDB ROW_FORMAT=DYNAMIC", "ENGINE=MyISAM");
  const narrow = legacy.replace("VARCHAR(20)", "VARCHAR(3)");
  const session = await readRiskContext(target, db.query);
  const [change] = compareSchemas(legacy, narrow, session.target);
  assert.equal(change.risk.level, "critical");
  assert.equal(change.risk.algorithm, null);
  await db.execute(legacy);
  await db.execute("INSERT INTO cost_probe VALUES(1,'abcdef')");
  await db.execute(sql(legacy, narrow));
  assert.equal(await value(), "abc");
  await db.execute("DROP TABLE cost_probe");
  console.log(
    "MySQL",
    version,
    "VARCHAR and VARBINARY byte boundaries, row formats, strict rejection and non-strict truncation on InnoDB and MyISAM verified",
  );
} finally {
  await db.close();
}
