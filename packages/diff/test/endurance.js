import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
  planDeployment,
  compareSchemas,
  planPreflight,
  runPreflight,
} from "../dist/analysis.js";

// Use distinct object names to exercise retained inputs as well as repeated
// plans. Collect after warm-up so module loading is outside the growth budget.
async function heap() {
  await setImmediate();
  global.gc();
  return process.memoryUsage().heapUsed;
}
const targets = [
  { dialect: "postgresql", version: "19" },
  { dialect: "mysql", version: "26.10" },
];
const samples = [];
for (let i = 0; i < 11000; i++) {
  const target = targets[i % 2],
    table = "document_" + i;
  const source =
    "CREATE TABLE " + table + "(id INT PRIMARY KEY, label VARCHAR(100));";
  const next =
    source + "CREATE INDEX lookup_" + i + " ON " + table + "(label);";
  const plan = planDeployment(source, next, target);
  assert.ok(plan.rollbackSQL);
  const applied = source + plan.forwardSQL;
  assert.deepEqual(compareSchemas(applied, next, target), []);
  assert.deepEqual(
    compareSchemas(applied + plan.rollbackSQL, source, target),
    [],
  );
  const narrow = source.replace("VARCHAR(100)", "VARCHAR(50)");
  const dirty = i % 4 < 2;
  const report = await runPreflight(source, narrow, target, async () => [
    { incompatible_rows: dirty ? "1" : "0" },
  ]);
  assert.equal(report.status, dirty ? "blocked" : "pass");
  if (i % 10 === 0)
    assert.throws(() => planPreflight(source, "CREATE TABLE corrupt(", target));
  if ((i + 1) % 1000 === 0) samples.push(await heap());
}
const growth = Math.max(...samples) - samples[0];
console.log(
  "10000 measured plans after 1000 warm-up iterations. Maximum retained heap growth MiB:",
  (growth / 2 ** 20).toFixed(2),
);
assert.ok(growth < 16 * 2 ** 20, "Unexpected retained heap growth");
