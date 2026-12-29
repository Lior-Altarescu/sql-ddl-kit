import { inlineOutput } from "../../../scripts/inline-output.mjs";
import { tsc } from "../../../scripts/tsc.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
const cwd = mkdtempSync(join(tmpdir(), "schema-consumer-"));
try {
  const npm = (args, dir = cwd) =>
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  const [pack] = Object.values(
    JSON.parse(
      npm(
        ["pack", "--ignore-scripts", "--json", "--pack-destination", cwd],
        process.cwd(),
      ),
    ),
  );
  for (const file of pack.files)
    assert.match(
      file.path,
      /^(dist\/[a-z-]+\.(js|d\.ts)|README\.md|LICENSE|package\.json)$/,
    );
  const dependencies = ["types", "core"].map((name) => {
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
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  npm([
    "install",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    ...dependencies,
    "./" + pack.filename,
  ]);
  const dir = join(cwd, "node_modules", pack.name);
  const readme = readFileSync(join(dir, "README.md"), "utf8");
  // The optional validator comes from this workspace's locked dev dependencies.
  const require = createRequire(import.meta.url);
  symlinkSync(
    dirname(require.resolve("ajv/package.json")),
    join(cwd, "node_modules/ajv"),
    "junction",
  );
  const samples = [...readme.matchAll(/^```js\n([\s\S]*?)^```$/gm)];
  assert.equal(samples.length, 4);
  for (const sample of samples) {
    const js = sample[1];
    const out =
      inlineOutput(js)?.value ??
      readme
        .slice(sample.index + sample[0].length)
        .match(/^\s*```json\n([\s\S]*?)\n```/)?.[1];
    assert.ok(out, "Missing JSON output");
    assert.deepEqual(
      JSON.parse(
        execFileSync(process.execPath, ["--input-type=module", "-e", js], {
          cwd,
        }),
      ),
      JSON.parse(out),
    );
  }
  writeFileSync(
    join(cwd, "consumer.mts"),
    `import {generateJsonSchema,type Options,type Result} from 'sql-ddl-kit-json-schema'
 const options:Options={dialect:'mysql',includeGeneratedExpressions:true}
 const r:Result=generateJsonSchema('CREATE TABLE t(id INT)', options)
 console.log(r.schemas.t.properties.id)`,
  );
  execFileSync(
    process.execPath,
    [
      tsc,
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "consumer.mts",
    ],
    { cwd, stdio: "inherit" },
  );
  console.log(
    pack.filename,
    pack.size,
    "bytes,",
    pack.files.length,
    "files. Four README outputs and strict TypeScript consumer passed.",
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
