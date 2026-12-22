import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { approve } from "./release-gates.mjs";

function stable(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error("Expected a stable npm version");
  return version.split(".").map(BigInt);
}

// Select before entering the protected environment. A missing package
// requires owner setup, never an automatic first publication.
export async function candidate(workspace, pkg, request = fetch) {
  if (pkg.private === true) return null;
  approve(workspace, pkg.version, pkg);
  const next = stable(pkg.version);
  const response = await request("https://registry.npmjs.org/" + pkg.name, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error("Registry lookup failed: " + response.status);
  const data = await response.json();
  const latest = data["dist-tags"]?.latest;
  if (
    data.name !== pkg.name ||
    !data.versions?.[latest] ||
    data.versions[latest].version !== latest
  )
    throw new Error("Invalid npm package metadata");
  const current = stable(latest);
  if (Object.hasOwn(data.versions, pkg.version)) return null;
  const i = next.findIndex((part, index) => part !== current[index]);
  if (i < 0 || next[i] < current[i]) throw new Error("Refusing npm downgrade");
  return pkg.version;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const workspace = process.argv[2];
  const pkg = JSON.parse(
    readFileSync(`packages/${workspace}/package.json`, "utf8"),
  );
  const version = await candidate(workspace, pkg);
  console.log(version ? `Release ${pkg.name}@${version}` : `Skip ${pkg.name}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version ?? ""}\n`);
}
