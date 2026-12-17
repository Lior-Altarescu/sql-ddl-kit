import assert from "node:assert/strict";
import { test } from "node:test";
import { baseline, checkPerformance, regressions } from "./performance.js";

for (const [db, sample] of Object.entries(baseline)) {
  test(
    db + " performance gate rejects changed workloads and invalid data",
    () => {
      assert.throws(
        () => regressions(db, { ...sample, sha256: "wrong" }),
        /workload changed/,
      );
      for (const parse of [undefined, Infinity, NaN, -1, 0]) {
        assert.throws(
          () => regressions(db, { ...sample, parse }),
          /Invalid measurement/,
        );
      }
    },
  );

  test(
    db + " performance gate bounds calibration and checks RSS separately",
    () => {
      const slow = { ...sample, reference: sample.reference * 10 };
      assert.deepEqual(
        regressions(db, {
          ...slow,
          parse: 3.5 * sample.parse,
          peakMiB: 1.5 * sample.peakMiB,
        }),
        [],
      );
      const failures = regressions(db, {
        ...slow,
        parse: 3.5 * sample.parse + 1,
        peakMiB: 1.5 * sample.peakMiB + 1,
      });
      assert.deepEqual(
        failures.map((f) => f.stage),
        ["parse", "peakMiB"],
      );
    },
  );

  test(
    db + " performance gate confirms a regression in the same stage",
    (t) => {
      t.mock.method(console, "warn", () => {});
      let calls = 0;
      checkPerformance(db, () => {
        calls++;
        return sample;
      });
      assert.equal(calls, 1);
      const slow = { ...sample, validateSchema: sample.validateSchema * 3 };
      for (const recovered of [
        sample,
        { ...sample, peakMiB: sample.peakMiB * 2 },
      ]) {
        const measurements = [slow, recovered];
        checkPerformance(db, () => measurements.shift());
        assert.equal(measurements.length, 0);
      }
      for (const stage of [
        "parse",
        "generate",
        "buildSchema",
        "validateSchema",
        "peakMiB",
      ]) {
        assert.throws(
          () =>
            checkPerformance(db, () => ({
              ...sample,
              [stage]: sample[stage] * 2,
            })),
          new RegExp("performance regression.*" + stage),
        );
      }
    },
  );
}
