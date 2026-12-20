import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, suites } from "./matrix.js";
import { expressionTargets } from "./expression-targets.js";
test("Docker planner preserves all suite/version checks and isolates incompatible images", () => {
  const jobs = plan(suites, expressionTargets);
  assert.equal(jobs.length, 6);
  assert.equal(jobs.flatMap((j) => j.tasks.flat()).length, 64);
  for (const { image, tasks } of jobs) {
    assert.deepEqual(
      tasks.filter((t) => t.length > 1),
      [["semantic", "inference"]],
    );
    assert.equal(
      tasks.flat().includes("postgis"),
      image.startsWith("postgres:"),
    );
  }
  assert.throws(() => plan(["unknown"], expressionTargets), /Unknown/);
});
