import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { approve } from "./release-gates.mjs";

// Last manually versioned tree. Only verified releases advance these cursors.
const initialTree = "c25c6e7d01f208c4fad017d35c4d7bf976805748";
export const order = ["types", "core", "json-schema", "diff"];
const parent = { core: "types", diff: "core", "json-schema": "core" };
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const save = (file, data) =>
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
const path = (w) => "packages/" + w + "/package.json";

export function affects(w, files) {
  return (
    files.some((file) => {
      const [, id, rel] = /^packages\/([^/]+)\/(.+)$/.exec(file) || [];
      if (id !== w) return false;
      return /^(src\/|bin\/|package\.json$|tsconfig(?:\.[^/]*)?\.json$|[^/]+\.d\.ts$)/.test(
        rel,
      );
    }) || Boolean(parent[w] && affects(parent[w], files))
  );
}

export function minor(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw Error("Invalid version");
  const [major, m] = version.split(".");
  return major + "." + (BigInt(m) + 1n) + ".0";
}

function cursor(w, name, baseline) {
  const prefix = name + "-v";
  const tags = git(
    "tag",
    "--merged",
    "HEAD",
    "--sort=-version:refname",
    "--list",
    prefix + "*",
  ).split("\n");
  for (const tag of tags) {
    const version = tag.slice(prefix.length);
    if (!/^\d+\.\d+\.\d+$/.test(version)) continue;
    const commit = git("rev-parse", tag + "^{commit}");
    if (git("merge-base", baseline, commit) === baseline)
      return { version, commit };
  }
  return {
    version: JSON.parse(git("show", baseline + ":" + path(w))).version,
    commit: baseline,
  };
}

// Only the coordinated GA transition overrides the automatic minor bump.
// Tags are still authoritative after each package reaches 1.x.
export function nextRelease(previous, manifestVersion) {
  if (previous.startsWith("0.") && manifestVersion === "1.0.0") return "1.0.0";
  return minor(previous);
}

export function plan(baseline = initialTree) {
  if (git("merge-base", baseline, "HEAD") !== baseline)
    throw Error("Missing release history");
  const result = {};
  for (const w of order) {
    const pkg = read(path(w));
    approve(w, pkg.version, pkg);
    const { version, commit } = cursor(w, pkg.name, baseline);
    const files = git(
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      commit,
      "HEAD",
      "--",
      "packages",
    ).split("\0");
    const changed = affects(w, files);
    result[w] = {
      name: pkg.name,
      previous: version,
      base: commit,
      changed,
      version: changed ? nextRelease(version, pkg.version) : version,
    };
  }
  return result;
}

export function materialize(result) {
  const lock = read("package-lock.json");
  for (const w of order) {
    const pkg = read(path(w));
    pkg.version = result[w].version;
    const dep = result[parent[w]];
    if (dep) {
      if (!Object.hasOwn(pkg.dependencies, dep.name))
        throw Error("Missing internal dependency");
      pkg.dependencies[dep.name] = "^" + dep.version;
    }
    const entry = lock.packages["packages/" + w];
    entry.version = pkg.version;
    if (pkg.dependencies) entry.dependencies = pkg.dependencies;
    save(path(w), pkg);
  }
  save("package-lock.json", lock);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [w, mode] = process.argv.slice(2);
  const result = plan();
  console.table(result);
  if (w) {
    if (!order.includes(w)) throw Error("Unknown workspace");
    const item = result[w];
    if (mode === "apply") {
      if (!item.changed || result[parent[w]]?.changed)
        throw Error("Plan changed or dependency has not released");
      materialize(result);
    }
    for (const [key, value] of Object.entries(item))
      appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
  }
}
