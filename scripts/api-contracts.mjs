import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = mkdtempSync(join(tmpdir(), "ddl-api-"));
const installs = {
  types: ["types"],
  core: ["types", "core"],
  diff: ["types", "core", "diff"],
  "json-schema": ["types", "core", "json-schema"],
};
const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));

function checkVersions(cwd, name, incompatible) {
  // npm ls validates the actual dependency edges, including pre-1.0 caret ranges.
  const args = ["ls", "--all", "--json", "--offline"];
  execFileSync("npm", args, { cwd });
  const manifest = join(cwd, "node_modules", name, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  rmSync(join(cwd, "node_modules/.package-lock.json"), { force: true });
  for (const version of incompatible) {
    writeFileSync(manifest, JSON.stringify({ ...pkg, version }));
    const result = spawnSync("npm", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 1, name + " should reject " + version);
    const { problems } = JSON.parse(result.stdout);
    assert(
      problems.some((problem) =>
        problem.startsWith("invalid: " + name + "@" + version),
      ),
      result.stdout,
    );
  }
}

try {
  const tarballs = {};
  for (const folder of Object.keys(installs)) {
    const output = execFileSync(
      "npm",
      [
        "pack",
        "--ignore-scripts",
        "--workspaces=false",
        "--offline",
        "--json",
        "--pack-destination",
        root,
      ],
      { cwd: "packages/" + folder, encoding: "utf8" },
    );
    const [pack] = Object.values(JSON.parse(output));
    tarballs[folder] = join(root, pack.filename);
  }
  for (const [folder, packages] of Object.entries(installs)) {
    const cwd = join(root, folder);
    mkdirSync(cwd);
    writeFileSync(
      join(cwd, "package.json"),
      '{"private":true,"type":"module"}',
    );
    execFileSync(
      "npm",
      [
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        ...packages.map((p) => tarballs[p]),
      ],
      { cwd },
    );
    copyFileSync(
      "scripts/api-contracts/" + folder + ".ts",
      join(cwd, "app.ts"),
    );
    copyFileSync("scripts/api-contracts/runtime.mjs", join(cwd, "runtime.mjs"));
    const run = (...args) =>
      execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
    run(
      tsc,
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "app.ts",
    );
    run("runtime.mjs", folder);
    run("app.js");
    if (folder === "core")
      checkVersions(cwd, "sql-ddl-kit-types", ["0.1.0", "0.3.0"]);
    if (folder === "diff" || folder === "json-schema")
      checkVersions(cwd, "sql-ddl-kit", ["0.2.0", "0.4.0"]);
    console.log(process.version, folder, "offline API contracts passed");
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
