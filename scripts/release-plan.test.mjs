import { test } from "node:test";
import assert from "node:assert/strict";
import { order, affects, minor } from "./release-plan.mjs";
import { candidate } from "./npm-candidate.mjs";

for (const [file, expected] of [
  ["README.md", []],
  ["docs/postgresql.md", []],
  [".github/workflows/ci.yml", []],
  ["packages/core/API.md", []],
  ["packages/types/README.md", []],
  ["packages/core/test/test.js", []],
  ["packages/diff/examples/run.js", []],
  ["packages/diff/src/sql.ts", ["diff"]],
  ["packages/json-schema/package.json", ["json-schema"]],
  ["packages/core/bin/pg-catalog.js", order.slice(1)],
  ["packages/core/src/index.ts", order.slice(1)],
  ["packages/types/schema.d.ts", order],
  ["packages/types/package.json", order],
])
  test("release scope for " + file, () =>
    assert.deepEqual(
      order.filter((w) => affects(w, [file])),
      expected,
    ),
  );

test("minor release resets patch and compares numerically", () => {
  assert.equal(minor("0.9.23"), "0.10.0");
  assert.equal(minor("2.1.9"), "2.2.0");
  assert.throws(() => minor("0.1.0-beta"));
});

test("retry requires identical contents and rejects stale release state", async () => {
  const pkg = { name: "sql-ddl-kit", version: "0.4.0", private: false };
  const registry = async () =>
    Response.json({
      name: pkg.name,
      "dist-tags": { latest: pkg.version },
      versions: { [pkg.version]: { ...pkg, dist: { integrity: "same" } } },
    });
  assert.equal(await candidate("core", pkg, registry, "0.3.3", "same"), null);
  await assert.rejects(candidate("core", pkg, registry, "0.3.3", "different"));
  await assert.rejects(
    candidate("core", { ...pkg, version: "0.5.0" }, registry, "0.3.3", "other"),
  );
});

import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  cpSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { plan, materialize, nextRelease } from "./release-plan.mjs";

test("committed history handles partial releases, retries, next pushes and dependency ranges", (t) => {
  const source = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "kit-history-"));
  t.after(() => {
    process.chdir(source);
    rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "tag.gpgsign=false",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
  };
  git("init", "-q");
  for (const w of order) {
    const p = "packages/" + w;
    mkdirSync(p + "/src", { recursive: true });
    cpSync(join(source, p, "package.json"), p + "/package.json");
  }
  cpSync(join(source, "package-lock.json"), "package-lock.json");
  commit();
  const initial = git("rev-parse", "HEAD");
  const preview = () => plan(initial);
  const changed = () => order.filter((w) => snapshot[w].changed);
  const mark = (w) => git("tag", snapshot[w].name + "-v" + snapshot[w].version);
  writeFileSync("packages/diff/src/index.ts", "first");
  commit();
  let snapshot = preview();
  assert.deepEqual(changed(), ["diff"]);
  const first = snapshot.diff.version;
  mark("diff");
  writeFileSync("packages/diff/src/index.ts", "second");
  commit();
  snapshot = preview();
  assert.equal(snapshot.diff.version, minor(first));
  writeFileSync("README.md", "no release tag yet");
  commit();
  assert.deepEqual(preview(), snapshot);
  mark("diff");
  writeFileSync("packages/types/index.d.ts", "changed");
  commit();
  snapshot = preview();
  assert.deepEqual(changed(), order);
  mark("types");
  snapshot = preview();
  assert.deepEqual(changed(), order.slice(1));
  mark("core");
  snapshot = preview();
  assert.deepEqual(changed(), ["json-schema", "diff"]);
  materialize(snapshot);
  const lock = JSON.parse(readFileSync("package-lock.json"));
  for (const w of changed()) {
    const entry = lock.packages["packages/" + w];
    assert.equal(
      entry.dependencies["sql-ddl-kit"],
      "^" + snapshot.core.version,
    );
    assert.equal(entry.version, snapshot[w].version);
    mark(w);
  }
  snapshot = preview();
  assert.deepEqual(changed(), []);
});

test("GA promotes every 0.x line once, then follows verified minor tags", () => {
  for (const previous of ["0.2.3", "0.4.0", "0.5.0"])
    assert.equal(nextRelease(previous, "1.0.0"), "1.0.0");
  assert.equal(nextRelease("1.0.0", "1.0.0"), "1.1.0");
  assert.equal(nextRelease("1.9.0", "1.0.0"), "1.10.0");
  assert.equal(nextRelease("0.4.0", "0.3.3"), "0.5.0");
});
