import { candidate } from "./npm-candidate.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  approve,
  checkDependencies,
  waitForPublication,
} from "./release-gates.mjs";

const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");
const manifest = (workspace) =>
  JSON.parse(read(`packages/${workspace}/package.json`));
const core = manifest("core");
const types = manifest("types");

const upstream = {
  types: "ci.yml",
  core: "publish-types.yml",
  "json-schema": "publish.yml",
  diff: "publish.yml",
};
test("production checks start on pushes to main", () => {
  assert.match(
    read(".github/workflows/ci.yml"),
    /^  push:\n    branches: \[main\]$/m,
  );
});

for (const [workspace, parentFile] of Object.entries(upstream)) {
  const pkg = manifest(workspace);
  const file =
    workspace === "core" ? "publish.yml" : `publish-${workspace}.yml`;
  test(`${file} publishes only the scanned, approved archive after CI`, () => {
    const yaml = read(".github/workflows/" + file);
    assert.match(yaml, /  push:\n    branches: \[main\]/);
    assert.doesNotMatch(
      yaml,
      /workflow_dispatch|workflow_run|pull_request|secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN/,
    );
    for (const guard of [
      "github.repository == 'Lior-Altarescu/sql-ddl-kit'",
      "github.event.repository.private == false",
      "github.ref == 'refs/heads/main'",
      "queue: max",
      "checks: ci.yml",
      parentFile,
      "environment: npm-production",
      "needs.prepare.outputs.publish",
      "id-token: write",
      "sha512sum",
      pkg.name + "-$VERSION.tgz",
      "--ignore-scripts --access public --provenance",
      "verify-release.yml",
    ])
      assert.ok(yaml.includes(guard), guard);
    assert.doesNotMatch(yaml, /actions\/checkout|npm ci|npm run|node scripts/);
    const build = read(".github/workflows/prepare.yml");
    assert.doesNotMatch(build, /id-token: write/);
    let last = -1;
    for (const step of [
      "wait-checks.sh",
      "git fetch --tags",
      "approval",
      "npm ci --ignore-scripts",
      "npm audit",
      "install-gitleaks.sh",
      "pack-$WORKSPACE.sh",
      'release-gates.mjs "$WORKSPACE" archive',
      "npm-candidate.mjs",
      "actions/upload-artifact",
    ]) {
      const index = build.indexOf(step, last + 1);
      assert.ok(index > last, step);
      last = index;
    }
    for (const [, action] of (yaml + build).matchAll(/uses: (?!\.\/)(\S+)/g))
      assert.match(action, /@[a-f0-9]{40}$/);
    assert.equal(yaml.match(/npm publish/g)?.length, 1);
  });

  test(`${workspace} requires an explicit unlock, correct package and exact approval`, () => {
    const unlocked = { ...pkg, private: false };
    approve(workspace, pkg.version, unlocked);
    for (const changes of [
      { private: true },
      { private: undefined },
      { name: "other" },
    ]) {
      assert.throws(() =>
        approve(workspace, pkg.version, { ...unlocked, ...changes }),
      );
    }
    assert.throws(() => approve(workspace, "latest", unlocked));
  });

  test(`${workspace} checks the complete dependency chain`, async () => {
    const pending =
      workspace === "types"
        ? []
        : workspace === "core"
          ? [types]
          : [core, types];
    await checkDependencies(workspace, pkg, async (url) => {
      const dependency = pending.shift();
      assert.equal(
        url,
        `https://registry.npmjs.org/${dependency.name}/${dependency.version}`,
      );
      return Response.json(dependency);
    });
    assert.equal(pending.length, 0);
  });
}

test("missing releases, stale dependencies and unexpected registry metadata block publication", async () => {
  const plugin = manifest("diff");
  await assert.rejects(
    checkDependencies(
      "core",
      core,
      async () => new Response(null, { status: 404 }),
    ),
    /HTTP 404/,
  );
  await assert.rejects(
    checkDependencies("core", core, async () => Response.json(core)),
    /Unexpected registry/,
  );
  await assert.rejects(
    checkDependencies("diff", plugin, async () =>
      Response.json({ ...core, dependencies: {} }),
    ),
    /must declare/,
  );
  await assert.rejects(
    checkDependencies("diff", plugin, async () => {
      throw new Error("offline");
    }),
    /offline/,
  );
});

test("auto releases skip locked and published versions and compare numbers", async () => {
  const registry = async (url) => {
    assert.equal(url, "https://registry.npmjs.org/sql-ddl-kit");
    return Response.json({
      name: core.name,
      "dist-tags": { latest: "0.9.0" },
      versions: {
        "0.9.0": { version: "0.9.0" },
        "0.8.0": { version: "0.8.0" },
      },
    });
  };
  const select = (version) =>
    candidate("core", { ...core, version, private: false }, registry);
  assert.equal(
    await candidate("core", { ...core, private: true }, assert.fail),
    null,
  );
  for (const version of ["0.8.0", "0.9.0"])
    assert.equal(await select(version), null);
  for (const version of ["0.9.1", "0.10.0", "1.0.0"])
    assert.equal(await select(version), version);
  for (const version of ["0.8.1", "0.10.0-rc.1", "0.010.0"])
    await assert.rejects(select(version));
});

test("auto releases fail closed on registry failures or unrecognized packages", async () => {
  for (const request of [
    async () => new Response(null, { status: 404 }),
    async () => Response.json({}),
    async () => {
      throw Error("offline");
    },
  ])
    await assert.rejects(
      candidate("core", { ...core, private: false }, request),
    );
});

test("a newly published dependency must resolve at its exact registry URL", async () => {
  const url = "https://registry.npmjs.org/" + types.name + "/" + types.version;
  let calls = 0;
  const waits = [];
  await checkDependencies("core", core, async (requested) =>
    waitForPublication(
      requested,
      async (actual, options) => {
        assert.equal(actual, url);
        assert.equal(options.redirect, "error");
        return ++calls === 3
          ? Response.json(types)
          : new Response(null, { status: 404 });
      },
      async (ms) => waits.push(ms),
    ),
  );
  assert.deepEqual(waits, [30000, 30000]);
});
test("registry propagation waits are bounded and other failures stop immediately", async () => {
  for (const [status, max] of [
    [404, 12],
    [403, 0],
    [500, 0],
  ]) {
    let waits = 0;
    await assert.rejects(
      checkDependencies("core", core, (url) =>
        waitForPublication(
          url,
          async () => new Response(null, { status }),
          async () => {
            waits++;
          },
        ),
      ),
      new RegExp("HTTP " + status),
    );
    assert.equal(waits, max);
  }
});

import { scanned, requireClean } from "./check-codeql.mjs";
test("require successful CodeQL analyses at the release revision and no serious open alerts", () => {
  const analyses = ["actions", "javascript-typescript"].map((language) => ({
    tool: { name: "CodeQL" },
    ref: "refs/heads/main",
    commit_sha: "current",
    category: "/language:" + language,
    error: "",
  }));
  assert.ok(scanned(analyses, "current"));
  assert.ok(!scanned(analyses, "stale"));
  assert.ok(!scanned(analyses.slice(1), "current"));
  assert.ok(
    !scanned([{ ...analyses[0], error: "failed" }, ...analyses], "current"),
  );
  const alert = (level) => ({ rule: { security_severity_level: level } });
  requireClean([alert("medium")]);
  for (const level of ["critical", "high"])
    assert.throws(() => requireClean([alert(level)]));
  assert.match(
    read(".github/workflows/ci.yml"),
    /node scripts\/check-codeql.mjs/,
  );
});

import { verifySource } from "./provenance.mjs";

test("attestations must match the package, workflow, archive and main revision", () => {
  const repository = "https://github.com/Lior-Altarescu/sql-ddl-kit";
  const ref = "refs/heads/main";
  const sha = "a".repeat(40);
  const version = "1.0.0";
  for (const suffix of ["", "-types", "-diff", "-json-schema"]) {
    const name = "sql-ddl-kit" + suffix;
    const statement = {
      subject: [
        {
          name: "pkg:npm/" + name + "@" + version,
          digest: { sha512: "archive" },
        },
      ],
      predicate: {
        buildDefinition: {
          externalParameters: {
            workflow: {
              ref,
              repository,
              path: ".github/workflows/publish" + suffix + ".yml",
            },
          },
          resolvedDependencies: [
            {
              uri: "git+" + repository + "@" + ref,
              digest: { gitCommit: sha },
            },
          ],
        },
      },
    };
    const payload = Buffer.from(JSON.stringify(statement)).toString("base64");
    const data = {
      attestations: [
        {
          predicateType: "https://slsa.dev/provenance/v1",
          bundle: { dsseEnvelope: { payload } },
        },
      ],
    };
    verifySource(data, name, version, "archive", sha);
    assert.throws(() => verifySource(data, name, version, "other", sha));
    assert.throws(() =>
      verifySource(data, name, version, "archive", "b".repeat(40)),
    );
    assert.throws(() =>
      verifySource(data, name + "-other", version, "archive", sha),
    );
    assert.throws(() =>
      verifySource({ attestations: [] }, name, version, "archive", sha),
    );
  }
});
