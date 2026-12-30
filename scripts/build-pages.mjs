import { buildDiscovery } from "./discovery.mjs";
import { metadata } from "./pages-meta.mjs";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const dest = "dist/pages";
cpSync("site", dest, { recursive: true });
// Use native ES modules in the worker. Only ship runtime files, never source maps.
for (const pkg of ["core", "diff", "json-schema"]) {
  const root = "packages/" + pkg + "/dist";
  for (const name of readdirSync(root, { recursive: true })) {
    if (!name.endsWith(".js")) continue;
    const folder = join(dest, pkg, name, "..");
    mkdirSync(folder, { recursive: true });
    const core = relative(folder, join(dest, "core/index.js")).replaceAll(
      "\\",
      "/",
    );
    const source = readFileSync(join(root, name), "utf8");
    writeFileSync(
      join(dest, pkg, name),
      source.replaceAll('from "sql-ddl-kit"', 'from "' + core + '"'),
    );
  }
}

const published = process.argv.includes("--published");
const versions = new Map();
if (published) {
  // The release workflow records a GitHub release only after npm verification.
  const repo = "https://api.github.com/repos/Lior-Altarescu/sql-ddl-kit";
  async function json(url, headers = {}) {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error(url + " returned " + response.status);
    return response.json();
  }
  const headers = process.env.GH_TOKEN
    ? { Authorization: "Bearer " + process.env.GH_TOKEN }
    : {};
  await Promise.all(
    ["", "-diff", "-types", "-json-schema"].map(async (suffix) => {
      const name = "sql-ddl-kit" + suffix;
      const pkg = await json("https://registry.npmjs.org/" + name + "/latest");
      if (
        pkg.name !== name ||
        !/^\d+\.\d+\.\d+$/.test(pkg.version) ||
        !pkg.dist?.attestations?.provenance
      )
        throw Error("Unverified npm release for " + name);
      const tag = name + "-v" + pkg.version;
      const release = await json(repo + "/releases/tags/" + tag, headers);
      if (release.draft || release.prerelease || release.tag_name !== tag)
        throw Error("Missing stable release " + tag);
      versions.set(name, "v" + pkg.version);
    }),
  );
}
const index = join(dest, "index.html");
const page = readFileSync(index, "utf8")
  .replace(
    /<title>.*?<\/title>/,
    metadata(
      "SQL DDL parser and schema tools for TypeScript · SQL DDL Kit",
      "Parse and validate MySQL and PostgreSQL DDL, compare schemas and generate migration SQL or JSON Schema in JavaScript and TypeScript. Try it in your browser.",
    ),
  )
  .replaceAll(
    /\{\{(sql-ddl-kit[\w-]*)\}\}/g,
    (_, name) => versions.get(name) ?? "local",
  );
writeFileSync(index, buildDiscovery(page));
