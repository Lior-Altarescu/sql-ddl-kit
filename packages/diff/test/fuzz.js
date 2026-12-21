// Offline differential checks. Pass an ordinal to replay a single failing case.
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, workerData } from "node:worker_threads";
import { expressionTargets } from "../../core/test/expression-targets.js";
import { diffSchemas } from "../dist/index.js";

import { total, pair } from "./fuzz-pairs.js";

function verify(i) {
  const config = expressionTargets[i % expressionTargets.length];
  const { source, desired, mode } = pair(i, config.dialect);
  let plan;
  try {
    plan = diffSchemas(source, desired, config);
    assert.equal(plan.identical, mode === 3);
    assert.equal(Boolean(plan.sql), mode !== 3);
    assert.equal(plan.risk.level === null, mode === 3);
    assert.equal(plan.risk.changes.length === 0, mode === 3);
    if (mode === 0) {
      assert.equal(plan.risk.level, "critical");
      assert.equal(plan.rollbackSQL, null);
      assert.ok(
        plan.risk.changes.some(
          (c) =>
            c.kind === "drop" &&
            c.object === "column" &&
            c.level === "critical",
        ),
      );
    }
    const applied = source + "\n" + plan.sql;
    const replay = diffSchemas(applied, desired, config);
    assert.equal(replay.identical, true);
    assert.equal(replay.sql, "");
    assert.deepEqual(replay.risk, { level: null, changes: [] });
    if (mode === 2) assert.ok(plan.rollbackSQL);
    if (plan.rollbackSQL)
      assert.equal(
        diffSchemas(applied + "\n" + plan.rollbackSQL, source, config)
          .identical,
        true,
      );
    return mode;
  } catch (error) {
    console.error({ i, config, source, desired, plan });
    throw error;
  }
}
if (!isMainThread) {
  const { start, end } = workerData;
  const counts = expressionTargets.map(() => ({
    pairs: 0,
    drops: 0,
    identical: 0,
    rollback: 0,
  }));
  for (let i = start; i < end; i++) {
    const mode = verify(i);
    const count = counts[i % counts.length];
    count.pairs++;
    if (mode === 0) count.drops++;
    if (mode === 2) count.rollback++;
    if (mode === 3) count.identical++;
  }
  const { parentPort } = await import("node:worker_threads");
  parentPort.postMessage(counts);
} else if (process.argv[2]) {
  const i = Number(process.argv[2]);
  assert.ok(Number.isInteger(i) && i >= 0 && i < total);
  verify(i);
  console.log("Replayed", i);
} else {
  const workers = Math.min(6, availableParallelism());
  const stats = expressionTargets.map((config) => ({
    ...config,
    pairs: 0,
    drops: 0,
    identical: 0,
    rollback: 0,
  }));
  await Promise.all(
    Array.from(
      { length: workers },
      (_, index) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: {
              start: Math.floor((total * index) / workers),
              end: Math.floor((total * (index + 1)) / workers),
            },
          });
          worker.once("message", (counts) =>
            counts.forEach((c, k) => {
              for (const field in c) stats[k][field] += c[field];
            }),
          );
          worker.once("error", reject);
          worker.once("exit", (code) =>
            code ? reject(new Error("worker exited " + code)) : resolve(),
          );
        }),
    ),
  );
  assert.equal(
    stats.reduce((n, s) => n + s.pairs, 0),
    total,
  );
  console.table(stats);
  console.log(
    total,
    "unique schema pairs passed in",
    Math.round(process.uptime()),
    "seconds",
  );
}
