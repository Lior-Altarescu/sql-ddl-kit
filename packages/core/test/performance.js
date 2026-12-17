import assert from "node:assert/strict";

// Rounded reference budgets from Node 24 and 26 on Linux x64. See PERFORMANCE.md.
export const baseline = {
  mysql: {
    sha256: "fea048384bd7ef07b65825d2d35e4b4381c18b95f5af6cf0818050aa1b8098cd",
    reference: 9,
    parse: 105,
    generate: 13,
    buildSchema: 130,
    validateSchema: 190,
    peakMiB: 260,
  },
  postgresql: {
    sha256: "f85d364bccbcd8ea2c98338b820ac55465eff5ef462ccff3525170800709328b",
    reference: 9,
    parse: 115,
    generate: 13,
    buildSchema: 140,
    validateSchema: 215,
    peakMiB: 260,
  },
};

export function regressions(db, sample) {
  const base = baseline[db];
  assert.equal(sample.sha256, base.sha256, "Performance workload changed");
  for (const key of Object.keys(base)) {
    if (key !== "sha256")
      assert(
        Number.isFinite(sample[key]) && sample[key] > 0,
        "Invalid measurement for " + key,
      );
  }
  // Give slower machines headroom without allowing a noisy calibration
  // sample to disable a check entirely.
  const scale = Math.min(2, Math.max(1, sample.reference / base.reference));
  const failures = [];
  for (const stage of [
    "parse",
    "generate",
    "buildSchema",
    "validateSchema",
    "peakMiB",
  ]) {
    const limit = base[stage] * (stage === "peakMiB" ? 1.5 : 1.75 * scale);
    if (sample[stage] > limit)
      failures.push({
        stage,
        measured: sample[stage],
        limit: +limit.toFixed(2),
      });
  }
  return failures;
}

export function checkPerformance(db, measure) {
  const failures = regressions(db, measure());
  if (!failures.length) return;
  console.warn(db, "Rechecking exceeded budgets in a fresh process", failures);
  const repeated = regressions(db, measure()).filter((second) =>
    failures.some((first) => first.stage === second.stage),
  );
  assert(
    !repeated.length,
    db + " performance regression " + JSON.stringify(repeated),
  );
}
