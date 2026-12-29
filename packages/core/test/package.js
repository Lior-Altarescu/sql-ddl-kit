import { tsc } from "../../../scripts/tsc.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = mkdtempSync(join(tmpdir(), "ddl-consumer-"));
const run = { cwd, encoding: "utf8" };
function npm(args, dir) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

try {
  // npm 12 keys results by package name. Earlier versions return an array.
  const [pack] = Object.values(
    JSON.parse(
      npm(
        ["pack", "--offline", "--json", "--pack-destination", cwd],
        process.cwd(),
      ),
    ),
  );
  const paths = new Set(pack.files.map((file) => file.path));
  const required = [
    "package.json",
    "README.md",
    "LICENSE",
    "API.md",
    "dist/index.js",
    "dist/index.d.ts",
    "bin/pg-catalog.js",
  ];
  for (const file of required) assert(paths.has(file), `Missing ${file}`);
  for (const file of paths)
    assert(
      required.includes(file) ||
        /^dist\/.+\.(js|d\.ts)$/.test(file) ||
        /^LICEN[CS]E(\.\w+)?$/i.test(file),
      `Unexpected ${file}`,
    );

  const dependencies = ["types"].map((name) => {
    const [archive] = Object.values(
      JSON.parse(
        npm(
          [
            "pack",
            "--workspaces=false",
            "--ignore-scripts",
            "--json",
            "--pack-destination",
            cwd,
          ],
          join(process.cwd(), "..", name),
        ),
      ),
    );
    return join(cwd, archive.filename);
  });
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  npm(
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      ...dependencies,
      "--no-fund",
      join(cwd, pack.filename),
    ],
    cwd,
  );
  // Compile the examples independently against the installed declarations.
  const readme = readFileSync(
    join(cwd, "node_modules/sql-ddl-kit-types/README.md"),
    "utf8",
  );
  const pages = readme + "\n" + readFileSync("../../README.md", "utf8");
  const examples = [...pages.matchAll(/^```ts\n([\s\S]*?)^```$/gm)];
  assert.equal(examples.length, 3);
  for (const example of examples) {
    const expected = pages
      .slice(example.index + example[0].length)
      .match(/^\s*```text\n([\s\S]*?)\n```/);
    assert.ok(expected);
    writeFileSync(join(cwd, "example.mts"), example[1]);
    execFileSync(
      process.execPath,
      [
        tsc,
        "--strict",
        "--module",
        "NodeNext",
        "--target",
        "ES2022",
        "example.mts",
      ],
      { cwd, stdio: "inherit" },
    );
    assert.equal(
      execFileSync(process.execPath, ["example.mjs"], run).trim(),
      expected[1],
    );
  }
  copyFileSync("test/package-consumer.ts", join(cwd, "app.ts"));
  copyFileSync("test/api-types.ts", join(cwd, "api-types.ts"));
  execFileSync(
    process.execPath,
    [
      tsc,
      "--strict",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--target",
      "ES2022",
      "--lib",
      "ES2022",
      "--module",
      "NodeNext",
      "app.ts",
      "api-types.ts",
    ],
    { cwd, stdio: "inherit" },
  );
  execFileSync(process.execPath, ["app.js"], { cwd, stdio: "inherit" });

  const bin = join(cwd, "node_modules/.bin/ddl-pg-catalog");
  const windows = process.platform === "win32";
  assert(existsSync(windows ? bin + ".cmd" : bin));
  const script = join(cwd, "node_modules", pack.name, "bin/pg-catalog.js");
  const cli = (args) =>
    spawnSync(
      windows ? process.execPath : bin,
      windows ? [script, ...args] : args,
      run,
    );
  const sql = cli(["--sql"]);
  assert.equal(sql.status, 0, sql.stderr);
  assert.match(sql.stdout, /manifest;\s*$/i);
  assert.match(cli(["--help"]).stdout, /Usage: ddl-pg-catalog/);
  const invalid = cli(["--unknown"]);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /Usage:/);
  const missing = spawnSync(process.execPath, [script], {
    ...run,
    env: { PATH: "" },
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /psql was not found/);
  console.log(
    `${pack.filename}: ${pack.size} bytes, ${paths.size} files. Installed ESM, types and CLI passed.`,
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
