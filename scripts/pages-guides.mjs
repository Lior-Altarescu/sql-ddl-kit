import { packages, routes, titles } from "./discovery.mjs";
import { metadata } from "./pages-meta.mjs";
// GitHub renders relative Markdown links. Pages serves HTML under /sql-ddl-kit/guides/.
import assert from "node:assert/strict";
import {
  cpSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";

const stage = "dist/guide-source";
const output = "dist/pages/guides";
const github = "https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/";
const references = new Map([
  ["api.md", "packages/core/API.md"],
  ["benchmarks.md", "packages/core/PERFORMANCE.md"],
]);
const pages = [
  ...readdirSync("docs").filter((name) => name.endsWith(".md")),
  ...references.keys(),
];
// Keep existing GitHub links and bookmarks while giving Pages stable topic URLs.
const topics = new Map([
  ["migration-0.2.md", "combine-plugins.html"],
  ["migration-0.3.md", "generated-prices.html"],
  ["migration-1.md", "installation.html"],
]);
const html = (name) =>
  topics.get(name) ??
  (name === "README.md" ? "index.html" : name.slice(0, -3) + ".html");

function prepare() {
  cpSync("docs", stage, { recursive: true });
  const index = [];
  for (const name of pages) {
    const source = readFileSync(
      references.get(name) ?? "docs/" + name,
      "utf8",
    ).replace(
      "](test/performance.js)",
      "](" + github + "packages/core/test/performance.js)",
    );
    const plain = source
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[`*#]/g, "")
      .replace(/<\/?(?:details|summary)>/g, "")
      .trim();
    const [title, ...body] = plain.split(/\r?\n/);
    index.push({
      title,
      href: html(name),
      text: body.join(" ").replace(/\s+/g, " ").trim(),
    });
    const converted = source
      .replaceAll("](../", "](" + github)
      .replace(/\]\(([\w.-]+\.md)(?=[)#])/g, (_, file) => {
        assert(pages.includes(file), name + " links to " + file);
        return "](" + html(file);
      })
      .replaceAll("<details>", '<details markdown="1">');
    writeFileSync(stage + "/" + name, converted);
  }
  writeFileSync("dist/pages/search.json", JSON.stringify(index));
}

const descriptions = {
  index:
    "Learn SQL DDL Kit with runnable bookstore examples, from inspecting your first table to comparing schemas and reviewing migration risks.",
  compatibility:
    "Check supported MySQL and PostgreSQL versions, runtime requirements and the limits of offline DDL analysis.",
  "dependency-graph":
    "Trace dependencies between columns, generated expressions and indexes to see which objects a schema change affects.",
  "dialect-reference":
    "Look up dialect-specific behavior for MySQL and PostgreSQL, including catalog resolution, types and expression handling.",
  expressions:
    "Parse a SQL expression and inspect its syntax tree, referenced columns and functions in JavaScript.",
  extensions:
    "Describe PostgreSQL extension types and their metadata for offline schema analysis without a database connection.",
  "getting-started":
    "Install SQL DDL Kit in Node.js and read column names from a bookstore table using a short JavaScript example.",
  "json-paths":
    "Parse MySQL JSON paths, distinguish static paths from dynamic expressions and inspect path segments.",
  "kit-plan":
    "Configure a reusable DDLKit instance with database settings, shared TypeScript contracts and plugins.",
  "combine-plugins":
    "Combine the diff and JSON Schema plugins to validate a bookstore table, describe rows and preview SQL with one DDLKit instance.",
  "generated-prices":
    "Review a generated price formula and compare the work MySQL and PostgreSQL perform when tax handling changes.",
  installation:
    "Choose SQL DDL Kit packages for your project, install them with npm and verify the shared schema model before deployment.",
  migrations:
    "Replay a sequence of DDL statements offline to inspect the resulting tables and diagnose migration errors.",
  mysql:
    "Configure MySQL target versions, session defaults and SQL modes for accurate offline DDL analysis.",
  parsing:
    "Parse MySQL or PostgreSQL DDL into a syntax tree, locate errors in source SQL and regenerate statements.",
  performance:
    "Measure throughput and memory usage for SQL DDL Kit on your machine with repeatable benchmark commands.",
  postgresql:
    "Configure PostgreSQL 18 or 19, resolve qualified table names and model PostgreSQL types and schemas.",
  "row-schemas":
    "Generate JSON Schema from MySQL and PostgreSQL tables and review how SQL types, nullability and required fields map to JSON.",
  "schema-builder":
    "Build an in-memory schema from CREATE and ALTER statements, then inspect tables, columns and indexes.",
  "schema-diff":
    "Compare current and desired SQL, preview migration statements and review lock, rewrite and data loss risks before execution.",
  "type-inference":
    "Infer expression types and check conversion risks for generated columns in MySQL and PostgreSQL.",
  validation:
    "Validate SQL definitions and interpret diagnostics for unknown columns, reserved names and unsupported syntax.",
  api: "Browse SQL DDL Kit exports, JavaScript function signatures, TypeScript contracts and configured DDLKit methods.",
  benchmarks:
    "Reproduce the core parser benchmarks and interpret timing and memory measurements across synthetic schema sizes.",
};
function finish() {
  for (const [source, destination] of topics) {
    const old = output + "/" + source.replace(/\.md$/, ".html");
    writeFileSync(output + "/" + destination, readFileSync(old));
    writeFileSync(
      old,
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=./${destination}"><title>SQL DDL Kit</title><a href="./${destination}">Open guide</a></html>`,
    );
  }
  const index = JSON.parse(readFileSync("dist/pages/search.json", "utf8"));
  for (const { title, href } of index) {
    const file = output + "/" + href;
    const description = descriptions[href.slice(0, -5)];
    assert(description, href + " needs a search description");
    const tags = metadata(
      (titles[href.slice(0, -5)] ?? title) + " · SQL DDL Kit",
      description,
      "guides/" + (href === "index.html" ? "" : href),
    );
    const body = readFileSync(file, "utf8").replace(
      /<title>.*?<\/title>/,
      () => tags,
    );
    assert(body.includes('rel="canonical"'), file);
    writeFileSync(file, body);
  }
  const paths = [
    "",
    ...routes.map((route) => route + "/"),
    ...index.map(({ href }) => "guides/" + (href === "index.html" ? "" : href)),
  ];
  const urls = paths.map(
    (p) =>
      "<url><loc>https://lior-altarescu.github.io/sql-ddl-kit/" +
      p +
      "</loc></url>",
  );
  writeFileSync(
    "dist/pages/sitemap.xml",
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      urls.join("\n") +
      "\n</urlset>",
  );
}
function addRoutes(files) {
  for (const route of routes) {
    files.set(
      "/sql-ddl-kit/" + route + "/",
      readFileSync("dist/pages/" + route + "/index.html", "utf8"),
    );
  }
}

function verify() {
  const site = new URL("https://lior-altarescu.github.io/sql-ddl-kit/guides/");
  const files = new Map(
    pages.map((name) => [
      new URL(html(name), site).pathname,
      readFileSync(output + "/" + html(name), "utf8"),
    ]),
  );
  for (const [file, body] of files) {
    assert(
      body.includes('property="og:image"') && body.includes('rel="canonical"'),
      file + " missing metadata",
    );
    assert(body.includes('id="article"'), file + " missing guide layout");
  }
  files.set("/sql-ddl-kit/", readFileSync("dist/pages/index.html", "utf8"));
  addRoutes(files);
  const xml = readFileSync("dist/pages/sitemap.xml", "utf8");
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(new Set(urls).size, files.size);
  for (const body of files.values())
    assert(urls.includes(body.match(/rel="canonical" href="([^"]+)"/)[1]));
  let count = 0;
  function check(file, href) {
    const link = new URL(href, new URL(file, site));
    if (link.origin !== site.origin) return;
    if (link.pathname.startsWith(site.pathname + "assets/")) {
      const asset = statSync(
        "dist/pages/" + link.pathname.slice("/sql-ddl-kit/".length),
      );
      assert(asset.isFile() && asset.size > 0, href);
      count++;
      return;
    }
    const target = files.get(
      link.pathname === site.pathname
        ? site.pathname + "index.html"
        : link.pathname,
    );
    assert(target, file + " links to missing guide " + href);
    if (link.hash) {
      const id = decodeURIComponent(link.hash.slice(1));
      assert(
        target.includes('id="' + id + '"'),
        file + " links to missing anchor " + href,
      );
    }
    count++;
  }
  for (const dir of ["core", "types", "diff", "json-schema"]) {
    const path = "packages/" + dir + "/";
    const home = JSON.parse(
      readFileSync(path + "package.json", "utf8"),
    ).homepage;
    const base = new URL("../", site).href;
    assert.equal(home, base + packages[dir][0] + "/");
    const readme = readFileSync(path + "README.md", "utf8");
    assert(
      readme.includes(home) &&
        readme.includes(base + "#playground") &&
        readme.includes(base + "guides/"),
      path + "missing Pages navigation",
    );
    assert(
      !readme.includes(github + "docs/"),
      path + "link to rendered guides instead",
    );
    for (const [, href] of readme.matchAll(/\]\((https:\/\/[^)]+)\)/g))
      check(path + "README.md", href);
  }
  for (const [file, body] of files) {
    for (const [, href] of body.matchAll(/<a\s[^>]*?href=["']([^"']+)["']/gi)) {
      check(file, href);
    }
  }
  assert(count >= pages.length, "Missing guide navigation");
  console.log(pages.length, "rendered guides and", count, "links checked");
}

if (process.argv[2] === "verify") verify();
else if (process.argv[2] === "finish") finish();
else prepare();
