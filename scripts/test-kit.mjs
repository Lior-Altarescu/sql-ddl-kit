import assert from "node:assert/strict";
import { expressionTargets } from "../packages/core/test/expression-targets.js";
import {
  mkdtempSync,
  readFileSync,
  copyFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const dir = mkdtempSync(join(tmpdir(), "ddl-plugins-"));
try {
  const archives = ["types", "core", "json-schema", "diff"].map((p) => {
    const [pack] = Object.values(
      JSON.parse(
        execFileSync(
          "npm",
          [
            "pack",
            "--ignore-scripts",
            "--workspaces=false",
            "--offline",
            "--json",
            "--pack-destination",
            dir,
          ],
          { cwd: "packages/" + p, encoding: "utf8" },
        ),
      ),
    );
    return "./" + pack.filename;
  });
  const run = (cmd, args) =>
    execFileSync(cmd, args, { cwd: dir, stdio: "inherit" });
  writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}');
  run("npm", [
    "install",
    "--ignore-scripts",
    "--offline",
    "--no-fund",
    "--no-audit",
    ...archives,
  ]);
  copyFileSync("scripts/kit-consumer.ts", join(dir, "app.ts"));
  const guide = readFileSync("docs/migration-0.2.md", "utf8");
  const example = guide.match(/^```ts\n([\s\S]*?)^```$/m)?.[1];
  if (!example) throw new Error("Missing migration example");
  writeFileSync(join(dir, "upgrade.ts"), example);
  run(process.execPath, [
    fileURLToPath(import.meta.resolve("typescript/bin/tsc")),
    "--strict",
    "--target",
    "ES2022",
    "--module",
    "NodeNext",
    "--exactOptionalPropertyTypes",
    "--noUncheckedIndexedAccess",
    "--verbatimModuleSyntax",
    "app.ts",
    "upgrade.ts",
  ]);
  run(process.execPath, ["app.js"]);
  // Run the actual CLI example outside the workspace against only the packed files.
  copyFileSync("examples/review.mjs", join(dir, "review.mjs"));
  writeFileSync(
    join(dir, "ambiguous.sql"),
    "CREATE TABLE contacts(id INT PRIMARY KEY, other VARCHAR(255) NOT NULL);",
  );
  for (const file of ["current.sql", "desired.sql"])
    copyFileSync("examples/contacts/" + file, join(dir, file));
  for (const { dialect, version } of expressionTargets) {
    const review = (desired = "desired.sql") =>
      JSON.parse(
        execFileSync(
          process.execPath,
          ["review.mjs", dialect, version, "current.sql", desired],
          { cwd: dir, encoding: "utf8" },
        ),
      );
    const unmapped = review("ambiguous.sql");
    assert.equal(unmapped.result.risk.level, "critical");
    assert.equal(unmapped.result.rollbackSQL, null);
    assert.match(unmapped.result.sql, /DROP COLUMN/);
    assert.match(unmapped.result.sql, /ADD COLUMN/);
    assert.equal(unmapped.result.identical, false);
    const mapped = review();
    assert.equal(mapped.validation.complete, true);
    assert.match(mapped.result.sql, /DROP COLUMN .email./);
    assert.match(mapped.result.sql, /ADD COLUMN .email_address./);
    assert.equal(mapped.result.risk.level, "critical");
    assert.equal(mapped.result.rollbackSQL, null);
    assert.deepEqual(mapped.insertSchemas.contacts.required, [
      "id",
      "email_address",
    ]);
  }
  console.log(
    "Packed replacement review passed for",
    expressionTargets.length,
    "version configurations.",
  );
  execFileSync(process.execPath, ["upgrade.js"], { cwd: dir });
  console.log(
    "All four offline tarballs passed TypeScript and runtime integration checks.",
  );
  if (process.argv.includes("--live"))
    execFileSync("bash", ["scripts/test-packed-live.sh", dir], {
      stdio: "inherit",
    });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
