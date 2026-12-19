import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { approve, checkDependencies } from "./release-gates.mjs";

const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");
const manifest = (workspace) =>
  JSON.parse(read(`packages/${workspace}/package.json`));
const core = manifest("core");
const types = manifest("types");

for (const workspace of ["types", "core", "json-schema", "diff"]) {
  const pkg = manifest(workspace);
  const file =
    workspace === "core" ? "publish.yml" : `publish-${workspace}.yml`;
  test(`${file} publishes only the scanned, approved archive after CI`, () => {
    const yaml = read(".github/workflows/" + file);
    assert.match(yaml, /\non:\n  workflow_dispatch:\n/);
    assert.doesNotMatch(
      yaml,
      /^  (push|pull_request|release|schedule|workflow_run):/m,
    );
    assert.match(
      yaml,
      /github.repository == 'Lior-Altarescu\/sql-ddl-kit' && github.event.repository.private == false && github.ref == 'refs\/heads\/main'/,
    );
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
