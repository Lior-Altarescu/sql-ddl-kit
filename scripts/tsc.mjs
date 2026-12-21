// Consumer tests run outside the workspace. Resolve the CLI declared by our
// own compiler, even when its executable is not a public module export.
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const require = createRequire(import.meta.url);
const manifest = require.resolve("typescript/package.json");
export const tsc = resolve(dirname(manifest), require(manifest).bin.tsc);
