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
    assert.match(yaml, /\non:\n  workflow_dispatch:\n/);
    assert.doesNotMatch(yaml, /^  (push|pull_request|release|schedule):/m);
    assert.match(
      yaml,
      /github.repository == 'Lior-Altarescu\/sql-ddl-kit' && github.event.repository.private == false && github.ref == 'refs\/heads\/main'/,
    );
    const parent = read(".github/workflows/" + parentFile).match(
      /^name: (.+)$/m,
    )?.[1];
    assert.ok(parent, parentFile + " needs a workflow name");
    assert.ok(
      yaml.includes(
        `  workflow_run:\n    workflows: ["${parent}"]\n    branches: [main]\n    types: [completed]`,
      ),
      file + " must follow " + parentFile + " on main",
    );
    const event = workspace === "types" ? "push" : "workflow_run";
    for (const guard of [
      `github.event.workflow_run.event == '${event}'`,
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.head_repository.full_name == github.repository",
      "github.event.workflow_run.head_sha == github.sha",
      `group: npm-release-${workspace}`,
      `node scripts/npm-candidate.mjs ${workspace}`,
      "needs.select.result == 'success'",
      "needs.select.outputs.version != ''",
      "inputs.version || needs.select.outputs.version",
    ])
      assert.ok(yaml.includes(guard), guard);
    assert.match(yaml, /environment: npm-production/);
    assert.match(yaml, /id-token: write/);
    assert.doesNotMatch(yaml, /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
    for (const [, action] of yaml.matchAll(/uses: (\S+)/g))
      assert.match(action, /@[a-f0-9]{40}$/);
    const steps = [
      `node scripts/release-gates.mjs ${workspace} approval`,
      "ci.yml/runs?branch=main&head_sha=$GITHUB_SHA&event=push",
      'test "$result" = success',
      "npm ci --ignore-scripts",
      "bash scripts/install-gitleaks.sh",
      workspace === "core"
        ? "npm run security:check"
        : `npm run pack:${workspace}`,
      `node scripts/release-gates.mjs ${workspace} archive`,
      "commits/main",
      `npm publish --registry=https://registry.npmjs.org/ "./${pkg.name}-$APPROVED_VERSION.tgz" --ignore-scripts --access public --provenance`,
    ];
    let offset = 0;
    for (const step of steps) {
      const found = yaml.indexOf(step, offset);
      assert.ok(found >= 0, "Missing or out of order: " + step);
      offset = found + step.length;
    }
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
