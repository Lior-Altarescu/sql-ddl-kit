import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { waitForPublication } from "./release-gates.mjs";

const { PACKAGE: name, VERSION: version, DIGEST: digest } = process.env;
assert.match(name, /^sql-ddl-kit(?:-types|-json-schema|-diff)?$/);
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.match(digest, /^[a-f0-9]{128}$/);
const response = await waitForPublication(
  "https://registry.npmjs.org/" + name + "/" + version,
);
assert.equal(response.status, 200);
const published = await response.json();
assert.equal(published.name, name);
assert.equal(published.version, version);
assert.equal(
  published.dist.integrity,
  "sha512-" + Buffer.from(digest, "hex").toString("base64"),
);
const cwd = mkdtempSync(join(tmpdir(), "verify-kit-"));
try {
  writeFileSync(join(cwd, "package.json"), '{"private":true}');
  execFileSync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--registry=https://registry.npmjs.org",
      name + "@" + version,
    ],
    { cwd, stdio: "inherit" },
  );
  const installed = JSON.parse(readFileSync(join(cwd, "package-lock.json")))
    .packages["node_modules/" + name];
  assert.equal(installed.integrity, published.dist.integrity);
  if (name.endsWith("-types"))
    assert.ok(
      readFileSync(join(cwd, "node_modules", name, "index.d.ts")).length,
    );
  else
    execFileSync(
      process.execPath,
      ["--input-type=module", "-e", "await import(process.argv[1])", name],
      { cwd, stdio: "inherit" },
    );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
