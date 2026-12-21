// 150,000 additional, distinct ordered pairs focused on automatic matching.
// The original width and integer default encode the ordinal uniquely.
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import {
  Worker,
  isMainThread,
  workerData,
  parentPort,
} from "node:worker_threads";
import { expressionTargets } from "../../core/test/expression-targets.js";
import { SchemaDiff } from "../dist/index.js";

const total = 150000;
const clients = expressionTargets.map((config) => new SchemaDiff(config));
function verify(i) {
  const code = (i * 7919 + 41357) % total;
  const k = i % clients.length;
  const pg = expressionTargets[k].dialect === "postgresql";
  const mode = Math.floor(i / clients.length) % 10;
  const width = 32 + (code % 300);
  const q = pg ? '"' : "`";
  const table = (cols) =>
    "CREATE TABLE accounts(id INT PRIMARY KEY," +
    cols +
    ")" +
    (pg ? "" : " ENGINE=InnoDB CHARSET=utf8mb4") +
    ";";
  const age = "age INT DEFAULT " + Math.floor(code / 300);
  const wrap = (name, len) => q + name + q + " VARCHAR(" + len + ")";
  const from = mode === 8 ? "first_name" : "email";
  const source = table(
    pg
      ? [age, "phone VARCHAR(40)", wrap(from, width)]
      : [wrap(from, width), age, "phone VARCHAR(40)"],
  );
  const other =
    mode === 8 ? "last_name" : mode === 9 ? "email" : "email_address";
  const name =
    wrap(
      other,
      mode === 1 || mode === 3 ? width + 12 : mode === 4 ? width - 1 : width,
    ) + (mode === 7 ? " NOT NULL" : "");
  const move = [2, 3, 9].includes(mode);
  const phone =
    mode === 5 || mode === 6 ? "phone_number VARCHAR(40)" : "phone VARCHAR(40)";
  const desired = table(
    pg
      ? move
        ? [name, age, phone]
        : [age, phone, name]
      : move
        ? [age, name, phone]
        : [name, age, phone],
  );
  const indexed = mode === 6;
  const index = (n) =>
    indexed ? "CREATE INDEX ix ON accounts(" + n + ");" : "";
  const a = source + index(from),
    b = desired + index(other);
  const client = clients[k];
  let plan;
  try {
    plan = client.compare(a, b);
    assert.equal(plan.identical, false);
    assert.doesNotMatch(plan.sql, /RENAME COLUMN|CHANGE COLUMN/);
    if (pg && move) {
      assert.equal(plan.sql, "");
      assert.equal(plan.rollbackSQL, null);
      assert.ok(
        plan.risk.changes.some((c) =>
          c.reasons.some((r) => /withheld/.test(r)),
        ),
      );
      return "blocked";
    }
    assert.ok(plan.sql);
    const n = mode === 9 ? 0 : mode === 5 || mode === 6 ? 2 : 1;
    for (const kind of ["drop", "add"])
      assert.equal(
        plan.risk.changes.filter(
          (c) => c.object === "column" && c.kind === kind,
        ).length,
        n,
      );
    if (n) {
      assert.equal(plan.risk.level, "critical");
      assert.equal(plan.rollbackSQL, null);
    }
    assert.equal(client.compare(a + plan.sql, b).identical, true);
    return "planned";
  } catch (e) {
    console.error(
      JSON.stringify({ i, config: expressionTargets[k], a, b, plan }),
    );
    throw e;
  }
}
if (!isMainThread) {
  const stats = { planned: 0, blocked: 0 };
  for (let i = workerData.start; i < workerData.end; i++) stats[verify(i)]++;
  parentPort.postMessage(stats);
} else if (process.argv[2]) {
  const i = Number(process.argv[2]);
  assert.ok(Number.isInteger(i) && i >= 0 && i < total);
  console.log(i, verify(i));
} else {
  const workers = Math.min(6, availableParallelism());
  const stats = { planned: 0, blocked: 0 };
  await Promise.all(
    Array.from(
      { length: workers },
      (_, i) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: {
              start: Math.floor((total * i) / workers),
              end: Math.floor((total * (i + 1)) / workers),
            },
          });
          worker.once("message", (counts) => {
            stats.planned += counts.planned;
            stats.blocked += counts.blocked;
          });
          worker.once("error", reject);
          worker.once("exit", (code) =>
            code ? reject(Error("worker exit " + code)) : resolve(),
          );
        }),
    ),
  );
  assert.equal(stats.planned + stats.blocked, total);
  console.log(
    total,
    "automatic comparisons passed",
    stats,
    Math.round(process.uptime()),
    "seconds",
  );
}
