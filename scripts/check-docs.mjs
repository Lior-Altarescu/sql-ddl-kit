import { inlineOutput } from "./inline-output.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsers } from "prettier/plugins/markdown";
import * as api from "sql-ddl-kit";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const permission = process.allowedNodeEnvironmentFlags.has("--permission")
  ? "--permission"
  : "--experimental-permission";
const npmPage = "packages/core/README.md";
const apiPage = "packages/core/API.md";
const pages = new Map();
const external = new Set();
const errors = [];
let examples = 0,
  outputs = 0,
  links = 0;

function* walk(node) {
  yield node;
  for (const child of node.children ?? []) yield* walk(child);
}

for (const dir of [
  ".",
  "packages/core",
  "packages/types",
  "packages/json-schema",
  "packages/diff",
  "docs",
]) {
  for (const name of readdirSync(dir, { recursive: dir === "docs" })) {
    if (!name.endsWith(".md")) continue;
    const file = join(dir, name).replaceAll("\\", "/");
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    const nodes = [...walk(await parsers.markdown.parse(text, {}))];
    const anchors = new Set();
    for (const node of nodes.filter((n) => n.type === "heading")) {
      const slug = [...walk(node)]
        .map((n) => n.value ?? "")
        .join("")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, "")
        .replaceAll(" ", "-");
      let id = slug;
      for (let i = 1; anchors.has(id); i++) id = slug + "-" + i;
      anchors.add(id);
    }
    pages.set(file, { text, nodes, anchors });
  }
}

function checkLink(file, href) {
  links++;
  assert(href, "Empty link");
  const url = new URL(href, "https://local.invalid/" + file);
  const project = "/Lior-Altarescu/sql-ddl-kit";
  let path = decodeURIComponent(url.pathname);
  if (url.hostname === "local.invalid") {
    if (file === npmPage || file === "packages/diff/README.md")
      assert(href.startsWith("#"), "Use absolute links on npm");
  } else {
    assert.equal(url.protocol, "https:", "Use HTTPS links");
    // Resolve links to the current branch against the candidate checkout.
    const prefix =
      (url.hostname === "github.com" &&
        ["/blob/main/", "/tree/main/", "/raw/main/"].find((next) =>
          path.startsWith(project + next),
        )) ||
      (url.hostname === "raw.githubusercontent.com" &&
        ["/main/", "/refs/heads/main/"].find((next) =>
          path.startsWith(project + next),
        ));
    if (!prefix) {
      external.add(url.href.split("#")[0]);
      return;
    }
    path = path.slice(project.length + prefix.length - 1);
  }
  let target = relative(root, resolve("." + path)).replaceAll("\\", "/");
  assert(!target.startsWith(".."), "Link escapes repository");
  const directory = statSync(target || ".").isDirectory();
  if (!url.hash) return;
  if (directory) target = target ? target + "/README.md" : "README.md";
  if (target.endsWith(".md")) {
    assert(
      pages.get(target)?.anchors.has(decodeURIComponent(url.hash.slice(1))),
      "Unknown heading",
    );
  }
}

function execute(block, next) {
  examples++;
  const result = spawnSync(
    process.execPath,
    [
      permission,
      // Resolve imports through the allowed workspace paths under Node permissions.
      "--preserve-symlinks",
      ...[
        "node_modules/sql-ddl-kit",
        "node_modules/sql-ddl-kit-diff",
        "node_modules/sql-ddl-kit-json-schema",
        "packages/diff/package.json",
        "packages/diff/dist",
        "packages/json-schema/package.json",
        "packages/json-schema/dist",
        "packages/core/dist",
        "packages/core/package.json",
        "packages/core/examples",
      ].map((path) => "--allow-fs-read=" + resolve(path)),
      "--input-type=module",
      "-",
    ],
    { input: block.value, encoding: "utf8", env: {}, timeout: 10000 },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  next = inlineOutput(block.value) ?? next;
  if (next?.type !== "code" || !["json", "text", "sql"].includes(next.lang))
    return;
  const actual = result.stdout.trimEnd();
  if (next.lang === "json")
    assert.deepEqual(JSON.parse(actual), JSON.parse(next.value));
  else if (next.lang === "sql")
    assert.ok(actual.endsWith(next.value.trimEnd()), actual);
  else assert.equal(actual, next.value.trimEnd());
  outputs++;
}

for (const [file, { nodes, text }] of pages) {
  const previous = outputs;
  for (const [i, node] of nodes.entries()) {
    const line = node.position?.start.line ?? 1;
    try {
      if (node.type === "code") {
        const raw = text.slice(
          node.position.start.offset,
          node.position.end.offset,
        );
        if (raw.startsWith("```"))
          assert(/\n *``` *$/.test(raw), "Unclosed code block");
        if (file === npmPage)
          assert.notEqual(
            node.lang,
            "mermaid",
            "Use an image for diagrams on npm",
          );
        // JSON Schema and diff examples run against the installed tarball in test:package.
        if (
          file !== "packages/json-schema/README.md" &&
          file !== "packages/diff/README.md" &&
          ["js", "javascript"].includes(node.lang)
        )
          execute(node, nodes[i + 1]);
        if (node.lang === "json") {
          assert(
            ["js", "javascript"].includes(nodes[i - 1]?.lang),
            "JSON output must directly follow a JS example",
          );
          JSON.parse(node.value);
        }
      }
      if (node.type === "image")
        assert(node.alt?.trim(), "Missing image alt text");
      if (node.url !== undefined) checkLink(file, node.url);
      if (node.type === "html") {
        assert(
          !/<(?:script|iframe|style)\b/i.test(node.value),
          "Unsupported HTML",
        );
        for (const [, href] of node.value.matchAll(
          /\b(?:href|src|srcset)=["']([^"']+)["']/gi,
        ))
          checkLink(file, href);
      }
    } catch (e) {
      errors.push(file + ":" + line + " " + (node.url ?? "") + " " + e.message);
    }
  }
  if ([npmPage, "README.md"].includes(file) && outputs === previous)
    errors.push(file + " needs a runnable example with checked output");
}

// Extract documented runtime signatures, excluding instance and client methods.
const documented = new Set();
for (const node of pages.get(apiPage).nodes) {
  if (node.type !== "inlineCode") continue;
  const name = /^(\w+)\(/.exec(node.value)?.[1];
  if (name && !["query", "dependenciesOf", "dependentsOf"].includes(name))
    documented.add(name);
  if (["SqlSyntaxError", "postgresCatalogSQL", "DDLKit"].includes(node.value))
    documented.add(node.value);
}
assert.deepEqual(
  [...documented].sort(),
  Object.keys(api).sort(),
  "Update the public API reference",
);

if (process.argv.includes("--external")) {
  for (const url of external) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      await res.body?.cancel();
      if (
        res.status === 403 &&
        /^https:\/\/www\.npmjs\.com\/package\/sql-ddl-kit(?:-diff|-json-schema|-types)?$/.test(
          url,
        )
      ) {
        // The npm site may block automated requests. Verify package identity separately.
        const name = url.split("/").at(-1);
        const registry = await fetch(
          "https://registry.npmjs.org/" + name + "/latest",
          {
            signal: AbortSignal.timeout(12000),
          },
        );
        assert(
          registry.ok && (await registry.json()).name === name,
          "npm registry lookup failed",
        );
        console.warn(
          url +
            " blocked automated access (403). Package verified through the public registry.",
        );
      } else if (!res.ok) errors.push(url + " HTTP " + res.status);
    } catch (e) {
      errors.push(url + " " + e.message);
    }
  }
}
console.log(
  `${pages.size} pages, ${examples} JS examples, ${outputs} output checks, ` +
    `${documented.size} exports, ${links} links (${external.size} distinct external URLs ` +
    (process.argv.includes("--external") ? "checked)" : "skipped)"),
);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
