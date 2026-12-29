import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const packages = {
  types: { name: "sql-ddl-kit-types" },
  core: { name: "sql-ddl-kit", requires: "types" },
  "json-schema": { name: "sql-ddl-kit-json-schema", requires: "core" },
  diff: { name: "sql-ddl-kit-diff", requires: "core" },
};

function manifest(workspace) {
  return JSON.parse(
    readFileSync(
      new URL(`../packages/${workspace}/package.json`, import.meta.url),
    ),
  );
}

export function approve(workspace, version, pkg) {
  if (
    !Object.hasOwn(packages, workspace) ||
    pkg.name !== packages[workspace].name ||
    pkg.private !== false ||
    pkg.version !== version ||
    !/^\d+\.\d+\.\d+$/.test(version)
  ) {
    throw new Error(
      "Expected an explicitly unlocked package at the approved stable version",
    );
  }
}

// npm can return 404 for several minutes after a successful upstream
// publish. Retry only the read. Never resubmit a publication or relax the
// exact name and version checks below.
export async function waitForPublication(url, request = fetch, pause = delay) {
  for (let attempt = 0; ; attempt++) {
    const response = await request(url, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 404 || attempt === 12) return response;
    await response.body?.cancel();
    console.warn("Waiting for npm to serve " + url);
    await pause(30000);
  }
}

export async function checkDependencies(workspace, pkg, request = fetch) {
  // Check the published parser's own dependency as well as the plugin's.
  const dependency = packages[workspace].requires;
  if (!dependency) return;
  const { name } = packages[dependency];
  const { version } = manifest(dependency);
  if (pkg.dependencies?.[name] !== `^${version}`) {
    throw new Error(`${pkg.name} must declare ${name}@^${version}`);
  }
  const response = await request(
    `https://registry.npmjs.org/${name}/${version}`,
    {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok)
    throw new Error(
      `Cannot confirm ${name}@${version} on npm (HTTP ${response.status})`,
    );
  const published = await response.json();
  if (published.name !== name || published.version !== version) {
    throw new Error(`Unexpected registry response for ${name}@${version}`);
  }
  await checkDependencies(dependency, published, request);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , workspace, stage] = process.argv;
  const version = process.env.APPROVED_VERSION;
  const pkg = manifest(workspace);
  approve(workspace, version, pkg);
  if (stage === "archive") {
    const file = `${pkg.name}-${version}.tgz`;
    const packed = JSON.parse(
      execFileSync("tar", ["-xOf", file, "package/package.json"]),
    );
    approve(workspace, version, packed);
    await checkDependencies(workspace, packed, (url) =>
      waitForPublication(url),
    );
  } else if (stage !== "approval") {
    throw new Error("Expected approval or archive");
  }
}
