import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { diffSchemas, columnOrderQuery } from "../dist/index.js";
import { connectSession } from "./session.js";
import { documents } from "../examples/documents.js";
const [id, dialect, version] = process.argv.slice(2),
  pg = dialect === "postgresql";
const { before, plan } = documents({ dialect, version });
const args = [
  "exec",
  "-i",
  id,
  ...(pg
    ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
    : ["mysql", "-NBr", "--unbuffered", "-uroot", "ddl_test"]),
];
const q = (input) =>
  execFileSync("docker", args, {
    input,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 30000,
  }).trim();
if (pg) q("CREATE EXTENSION IF NOT EXISTS pgcrypto;");
q(before);
const values = Array.from(
  { length: 500 },
  (_, i) =>
    "(" + (i + 1) + ",'" + JSON.stringify({ path: "/Reports/Q1" }) + "')",
);
values.push("(42,'{}')", '(42,\'{"path":"/Reports/Q2"}\')');
q("INSERT INTO documents(tenant_id,metadata) VALUES " + values.join(",") + ";");
const hash = createHash("sha256").update("/reports/q1").digest("hex");
const where = "path_sha='" + hash + "'";
const lookup =
  "SELECT id FROM documents WHERE tenant_id=42 AND " +
  where +
  " AND lower(metadata ->> '" +
  (pg ? "path" : "$.path") +
  "')='/reports/q1';";
const rows = () =>
  q("SELECT id,tenant_id,path_sha FROM documents ORDER BY id;");
const original = rows();
assert.equal(q("SELECT COUNT(*) FROM documents WHERE " + where + ";"), "500");
assert.equal(q(lookup), "42");
const exists = () =>
  q(
    pg
      ? "SELECT COUNT(*) FROM pg_indexes WHERE schemaname='public' AND indexname='idx_tenant_path';"
      : "SELECT COUNT(DISTINCT index_name) FROM information_schema.statistics WHERE table_schema=database() AND table_name='documents' AND index_name='idx_tenant_path';",
  );
const blocker = spawn("docker", args);
const closed = once(blocker, "exit");
try {
  const ready = once(blocker.stdout, "data", {
    signal: AbortSignal.timeout(15000),
  });
  blocker.stdin.write(
    (pg
      ? "BEGIN; LOCK TABLE documents IN ACCESS EXCLUSIVE MODE;"
      : "LOCK TABLES documents WRITE;") + "SELECT 'ready';\n",
  );
  const [msg] = await ready;
  assert.match(msg.toString(), /ready/);
  const limit = pg
    ? "SET lock_timeout='300ms';\n"
    : "SET SESSION lock_wait_timeout=1;\n";
  const start = performance.now();
  assert.throws(
    () => q(limit + plan.sql),
    (e) => /lock wait timeout|lock timeout/i.test(e.stderr),
  );
  console.log(
    dialect,
    version,
    "blocked index build timed out in",
    Math.round(performance.now() - start),
    "ms",
  );
} finally {
  blocker.stdin.end(pg ? "ROLLBACK;\n" : "UNLOCK TABLES;\n");
  await closed;
}
assert.equal(exists(), "0");
assert.doesNotMatch(
  plan.sql + plan.rollbackSQL,
  /CONCURRENTLY|ALGORITHM|LOCK=/i,
);
const change = plan.risk.changes[0];
assert.equal("lock_mode" in change, false);
const builder = connectSession(id, pg, pg ? "public" : "ddl_test");
try {
  if (pg) {
    // PostgreSQL retains the acquired lock until commit. Observe it from a
    // second session without racing an index build on this small fixture.
    assert.equal(change.table_locks, "writes_blocked");
    await builder.execute("BEGIN");
    await builder.execute(plan.sql);
    const [{ pid }] = await builder.query("SELECT pg_backend_pid() AS pid");
    assert.equal(
      q(
        `SELECT COUNT(*) FROM pg_locks WHERE pid=${pid} AND relation='documents'::regclass AND granted AND mode='ShareLock';`,
      ),
      "1",
    );
    assert.equal(q(lookup), "42");
    assert.throws(
      () =>
        q(
          "SET lock_timeout='300ms'; UPDATE documents SET tenant_id=123 WHERE id=42;",
        ),
      (e) => /lock timeout/i.test(e.stderr),
    );
    await builder.execute("COMMIT");
    q("BEGIN; UPDATE documents SET tenant_id=123 WHERE id=42; ROLLBACK;");
  } else {
    // The InnoDB in-place index builder reports stages in performance_schema.
    assert.equal(change.algorithm, "INPLACE");
    assert.equal(change.table_locks, "none");
    const tableId = () =>
      q(
        "SELECT TABLE_ID FROM information_schema.INNODB_TABLES WHERE NAME='ddl_test/documents';",
      );
    const oldId = tableId();
    assert.match(oldId, /^\d+$/);
    q(
      "UPDATE performance_schema.setup_instruments SET ENABLED='YES' WHERE NAME LIKE 'stage/innodb/alter table%'; UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME IN ('events_stages_current','events_stages_history_long');",
    );
    const [{ thread }] = await builder.query(
      "SELECT PS_CURRENT_THREAD_ID() AS thread",
    );
    await builder.execute(plan.sql);
    assert.match(
      q(
        `SELECT EVENT_NAME FROM performance_schema.events_stages_history_long WHERE THREAD_ID=${thread};`,
      ),
      /stage\/innodb\/alter table/i,
    );
    assert.equal(tableId(), oldId);
  }
} finally {
  await builder.close();
}
console.log(
  dialect,
  version,
  pg
    ? "ShareLock blocked writes and allowed reads"
    : "InnoDB in-place index stages and unchanged table ID verified",
);
assert.equal(exists(), "1");
assert.equal(q(lookup), "42");
const explained = pg
  ? q("ANALYZE documents; EXPLAIN " + lookup)
  : q("ANALYZE TABLE documents; EXPLAIN FORMAT=JSON " + lookup);
assert.match(
  explained,
  pg
    ? /using idx_tenant_path|Index Scan on idx_tenant_path/i
    : /"(key|index_name)"\s*:\s*"idx_tenant_path"/i,
);
assert.equal(rows(), original);
q(plan.rollbackSQL);
assert.equal(exists(), "0");
assert.equal(rows(), original);
assert.equal(q(lookup), "42");
const projection = columnOrderQuery(
  before,
  before.replace(
    /(id (?:INT AUTO_INCREMENT|INTEGER GENERATED ALWAYS AS IDENTITY) PRIMARY KEY),\s*(tenant_id INT NOT NULL)/,
    "$2, $1",
  ),
  { dialect, version },
);
assert.equal(q(projection).split("\n").length, 502);
q("DROP TABLE documents;");
console.log(
  dialect,
  version,
  "documents: 502 rows, 500 hash matches, 1 tenant match, composite index selected, rollback preserved rows",
);
if (!pg) {
  const base =
    "CREATE TABLE fk_parent(id INT PRIMARY KEY) ENGINE=InnoDB; CREATE TABLE fk_child(v INT,b INT,CONSTRAINT fk_implicit FOREIGN KEY(v) REFERENCES fk_parent(id)) ENGINE=InnoDB;";
  q(base);
  const covered = diffSchemas(
    base,
    base + "CREATE INDEX ix_cover ON fk_child(v,b);",
    { dialect, version },
  );
  assert.equal(covered.rollbackSQL, null);
  q(covered.sql);
  const indexes = q(
    "SELECT DISTINCT index_name FROM information_schema.statistics WHERE table_schema=database() AND table_name='fk_child';",
  );
  assert.equal(indexes, "ix_cover");
  assert.throws(
    () => q("DROP INDEX ix_cover ON fk_child;"),
    (e) => /ERROR 1553/.test(String(e.stderr)),
  );
  q("DROP TABLE fk_child; DROP TABLE fk_parent;");
  console.log(
    "Confirmed InnoDB replaced the foreign key index and rejected a direct rollback",
  );
}
