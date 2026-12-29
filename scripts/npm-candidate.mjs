import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { approve } from "./release-gates.mjs";

function stable(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error("Expected a stable npm version");
  return version.split(".").map(BigInt);
}

// Select before entering the protected environment. A missing package
// requires owner setup, never an automatic first publication.
export async function candidate(
  workspace,
  pkg,
  request = fetch,
  expected,
  integrity,
) {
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
  if (Object.hasOwn(data.versions, pkg.version)) {
    if (
      expected &&
      (latest !== pkg.version ||
        !integrity ||
        data.versions[latest].dist?.integrity !== integrity)
    )
      throw Error("Version exists with different content or a newer release");
    return null;
  }
  if (expected && latest !== expected)
    throw Error("Unexpected npm latest, check release history");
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
  const hash = createHash("sha512")
    .update(readFileSync(pkg.name + "-" + pkg.version + ".tgz"))
    .digest();
  if (!process.env.EXPECTED_PREVIOUS) throw Error("Expected release baseline");
  const version = await candidate(
    workspace,
    pkg,
    fetch,
    process.env.EXPECTED_PREVIOUS,
    "sha512-" + hash.toString("base64"),
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    "digest=" + hash.toString("hex") + "\npublish=" + Boolean(version) + "\n",
  );
}
