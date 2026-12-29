import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { examples, versions } from "../dist/pages/examples.js";

assert.match(
  readFileSync("dist/pages/index.html", "utf8"),
  /href="\.\/guides\/"/,
);

// Load the actual Pages modules, including rewritten imports, without a browser.
globalThis.self = {};
let response;
globalThis.postMessage = (message) => {
  response = message;
};
await import("../dist/pages/worker.js");
for (const [dialect, targets] of Object.entries(versions)) {
  for (const version of targets) {
    const target = { dialect, version };
    const [books, generated, broken] = examples(dialect);
    function run(input, view) {
      response = undefined;
      self.onmessage({ data: { ...input, view, target } });
      return response;
    }
    for (const sample of [books, generated]) {
      assert.ok(run(sample, "Schema").value.length);
      assert.equal(run(sample, "AST").value[0].kind, "CreateTable");
      assert.ok(Object.keys(run(sample, "JSON Schema").value).length);
      assert.match(run(sample, "Diff").value, /ALTER TABLE/);
      assert.equal(
        run({ ...sample, current: sample.desired }, "Diff").value,
        "No changes.",
      );
    }
    assert.match(run(broken, "Schema").error, /UNKNOWN_COLUMN/);
    console.log(dialect, version, "passed");
  }
}
