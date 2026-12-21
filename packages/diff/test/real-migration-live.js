// Compare the SQL emitted from two CREATE snapshots against the original
// Mattermost migration files, including MySQL's guarded PREPARE/EXECUTE DDL.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { fixtures } from "../../core/test/real/fetch.js";
import { SchemaDiff } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const files = fixtures(pg ? "postgres" : "mysql", tmpdir());
function migration(n, direction = "up") {
  const match = files.filter(
    ({ file }) =>
      file.includes("-000" + n + "_") &&
      file.endsWith("." + direction + ".sql"),
  );
  assert.equal(match.length, 1);
  return match[0].sql;
}
const base = migration("093") + migration("099");
const stages = [base];
const changes = [
  [
    100,
    (sql) =>
      sql.replace(
        /(fileids [^,]+,)/i,
        "$1\n" + (pg ? "priority" : "Priority") + " text,",
      ),
  ],
  [
    103,
    (sql) =>
      sql.replace(
        "PRIMARY KEY (UserId, RequiredFeature",
        "SentAt bigint DEFAULT NULL, PRIMARY KEY (UserId, RequiredFeature",
      ),
  ],
  [
    104,
    (sql) =>
      sql
        .replace("RequiredFeature varchar(100)", "RequiredFeature varchar(255)")
        .replace("RequiredPlan varchar(26)", "RequiredPlan varchar(100)"),
  ],
  [109, (sql) => sql + migration(109)],
];
for (const [, change] of changes) stages.push(change(stages.at(-1)));
const seed = `INSERT INTO NotifyAdmin(UserId,RequiredPlan,RequiredFeature,Trial) VALUES('user','pro','reports',TRUE);
INSERT INTO Drafts(UserId,ChannelId,Message) VALUES('user','channel','café');`;
const diff = new SchemaDiff({ dialect, version });
const db = connectSession(id, pg, "ddl_test");
const use = (name) => (pg ? "SET search_path TO " + name : "USE " + name);
async function inspect(name) {
  await db.execute(use(name));
  return {
    // Compare visible order. PostgreSQL retains physical gaps after DROP.
    columns:
      await db.query(`SELECT table_name,column_name,is_nullable,column_default,data_type,character_maximum_length,collation_name
 FROM information_schema.columns WHERE table_schema='${name}' ORDER BY table_name,ordinal_position`),
    keys: await db.query(
      `SELECT table_name,constraint_name,column_name,ordinal_position FROM information_schema.key_column_usage WHERE table_schema='${name}' ORDER BY table_name,constraint_name,ordinal_position`,
    ),
    notify: await db.query("SELECT * FROM NotifyAdmin"),
    drafts: await db.query("SELECT * FROM Drafts"),
  };
}
try {
  for (const name of ["upstream_mm", "planned_mm"]) {
    await db.execute(
      "CREATE SCHEMA " + name + ";" + use(name) + ";" + base + seed,
    );
  }
  const initial = await inspect("upstream_mm");
  assert.equal(initial.columns.length, 14);
  assert.equal(initial.keys.length, 6);
  assert.equal(initial.drafts.length, 1);
  assert.equal(initial.notify.length, 1);
  const snapshots = [initial];
  for (const direction of ["up", "down", "up"]) {
    const reverse = direction === "down";
    for (const i of reverse ? [...changes.keys()].reverse() : changes.keys()) {
      const n = changes[i][0];
      const source = stages[i + Number(reverse)];
      const desired = stages[i + Number(!reverse)];
      const { sql } = diff.compare(source, desired);
      assert.ok(sql, n + " " + direction);
      assert.equal(
        diff.compare(source + "\n" + sql, desired).identical,
        true,
        sql,
      );
      await db.execute(use("upstream_mm") + ";" + migration(n, direction));
      await db.execute(use("planned_mm") + ";" + sql);
      // Mattermost MySQL 103 down checks STATISTICS, so unindexed SentAt
      // survives. Prove the upstream no-op, compare the generated rollback
      // with the previously captured catalog, then repair only the reference.
      if (!pg && reverse && n === 103) {
        assert.deepEqual(await inspect("upstream_mm"), snapshots[i + 1]);
        assert.deepEqual(await inspect("planned_mm"), snapshots[i]);
        await db.execute(
          "USE upstream_mm; ALTER TABLE NotifyAdmin DROP COLUMN SentAt",
        );
      }
      const expected = await inspect("upstream_mm");
      if (snapshots.length === i + 1) snapshots.push(expected);
      assert.deepEqual(expected, snapshots[i + Number(!reverse)]);
      assert.deepEqual(
        await inspect("planned_mm"),
        expected,
        n + " " + direction + " " + sql,
      );
    }
    if (reverse) assert.deepEqual(await inspect("planned_mm"), initial);
  }
  console.log(
    dialect,
    version,
    "12 Mattermost migration steps verified against independent catalogs and retained rows",
    pg ? "" : "(upstream 103 down no-op detected and corrected in reference)",
  );
} finally {
  await db.close();
}
