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
