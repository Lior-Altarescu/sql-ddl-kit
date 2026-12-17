// The bundled snapshots contain no procedures or completely inconclusive
// probes. Exercise both formats without changing the installed registry.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeMysqlProbe,
  decodePostgresSignature,
} from "../dist/semantic/registry.js";
test("a PostgreSQL procedure is not a scalar generated-column function", () => {
  const entry = decodePostgresSignature("consume_label|p|v|0|0||void||text");
  assert.equal(entry.kind, "procedure");
  assert.equal(entry.generated, "disallowed");
  assert.deepEqual(entry.parameters, ["text"]);
});
test("an incomplete MySQL probe cannot establish generated-column eligibility", () => {
  const entry = decodeMysqlProbe("ABS|1582,1366,1582");
  assert.equal(entry.generated, "unknown");
  assert.deepEqual(entry.arities, [1]);
});
