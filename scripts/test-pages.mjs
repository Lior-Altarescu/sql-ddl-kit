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
import { routes } from "./discovery.mjs";
assert.equal(new Set(routes).size, 21);
for (const path of routes) {
  const body = readFileSync("dist/pages/" + path + "/index.html", "utf8");
  assert(
    body.includes(
      'rel="canonical" href="https://lior-altarescu.github.io/sql-ddl-kit/' +
        path +
        '/"',
    ),
    path,
  );
  assert(
    home.includes("/sql-ddl-kit/" + path + "/") ||
      home.includes("./" + path + "/"),
    path,
  );
  if (path.startsWith("learn/")) continue;
  const view = body.match(/data-view="([^"]+)"/)[1];
  const dialect = body.match(/data-db="([^"]+)"/)[1];
  const desired = body.match(/id="sql">([^<]+)/)[1];
  const current = body.match(/id="before">([^<]+)/)?.[1] ?? "";
  response = undefined;
  self.onmessage({
    data: {
      view,
      desired,
      current,
      target: { dialect, version: versions[dialect][0] },
    },
  });
  assert(response.value, response.error || path);
  if (view === "Risk") assert.equal(response.value.level, "critical");
  if (view === "Dependencies")
    assert.match(response.value, /total → Index sales.by_total/);
  if (view === "Validate") assert.match(response.value, /Valid schema/);
}
console.log(routes.length, "discovery pages checked");
