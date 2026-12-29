import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { examples, versions } from "../dist/pages/examples.js";

assert.match(
  readFileSync("dist/pages/index.html", "utf8"),
  /href="\.\/guides\/"/,
);

const home = readFileSync("dist/pages/index.html", "utf8");
assert.equal(home.match(/class="badge"/g)?.length, 4);
assert(!home.includes("{{sql-ddl-kit"));
assert.match(home, /property="og:image"/);
const image = readFileSync("dist/pages/social.png");
assert.equal(image.readUInt32BE(16), 1200);
assert.equal(image.readUInt32BE(20), 630);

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
    const changes = run(
      {
        current: "CREATE TABLE t (a INT, b INT);",
        desired: "CREATE TABLE t (b BIGINT, c INT);",
      },
      "Diff",
    );
    assert.deepEqual(
      changes.columns.map((c) => c.action + " " + c.name).sort(),
      ["Added t.c", "Modified t.b", "Removed t.a"],
    );
    assert.match(run(broken, "Schema").error, /UNKNOWN_COLUMN/);
    console.log(dialect, version, "passed");
  }
}
