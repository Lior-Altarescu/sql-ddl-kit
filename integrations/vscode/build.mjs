import { build } from "esbuild";
import { mkdirSync, copyFileSync } from "node:fs";
mkdirSync("vscode/dist", { recursive: true });
await build({
  entryPoints: {
    extension: "src/extension.ts",
    worker: "src/editor-worker.ts",
  },
  platform: "node",
  format: "cjs",
  target: "node22",
  bundle: true,
  external: ["vscode"],
  outdir: "vscode/dist",
  outExtension: { ".js": ".cjs" },
  legalComments: "eof",
});
for (const name of ["mylite_bg.wasm"])
  copyFileSync("node_modules/mylitedb/pkg/" + name, "vscode/dist/" + name);
for (const name of [
  "LICENSE",
  "THIRD-PARTY-NOTICES.txt",
  "SQL-DDL-KIT-LICENSE.txt",
])
  copyFileSync("node_modules/mylitedb/" + name, "vscode/dist/MyLiteDB-" + name);
copyFileSync("../LICENSE", "vscode/dist/LICENSE");
