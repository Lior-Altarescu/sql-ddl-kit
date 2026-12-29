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
