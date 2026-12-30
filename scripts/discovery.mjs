import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { metadata } from "./pages-meta.mjs";
import { articles } from "./recipes.mjs";
const repo = "https://github.com/Lior-Altarescu/sql-ddl-kit";
const root = "dist/pages/";
export const packages = {
  core: [
    "sql-ddl-parser",
    "SQL DDL parser for JavaScript and TypeScript",
    "Parse CREATE and ALTER statements in order or replay them to inspect the resulting MySQL or PostgreSQL tables, keys and indexes.",
    "parsing",
    "mysql-ddl-parser",
    0,
  ],
  diff: [
    "sql-schema-diff",
    "SQL schema diff and migration generator for Node.js",
    "Compare two SQL definitions offline. Preview migration statements and inspect potential data loss, locks and rewrites before running a migration.",
    "schema-diff",
    "compare-sql",
    2,
  ],
  "json-schema": [
    "sql-to-json-schema",
    "Convert SQL tables to JSON Schema in Node.js",
    "Generate a row contract from MySQL or PostgreSQL DDL. Check required properties and nullable values before connecting a validator to your API.",
    "row-schemas",
    "json-schema-converter",
    1,
  ],
  types: [
    "typescript-sql-types",
    "TypeScript types for SQL syntax trees and schemas",
    "Use shared declarations for database configurations, SQL statements and schema models. The interactive example below uses the core parser to display the objects your TypeScript code receives.",
    "api",
    "postgresql-ddl-parser",
    10,
  ],
};
const tools = [
  [
    "json-schema-converter",
    "SQL to JSON Schema converter",
    "Convert CREATE TABLE statements into JSON Schema for stored rows. Try removing NOT NULL and compare the property types.",
    "JSON Schema",
    "json-schema",
    1,
  ],
  [
    "compare-sql",
    "SQL schema diff checker",
    "Paste the current and desired definitions for the same database dialect. Review the generated ALTER statements before applying them.",
    "Diff",
    "diff",
    4,
  ],
  [
    "mysql-ddl-parser",
    "Online MySQL DDL parser",
    "Inspect a MySQL syntax tree. Expand the example with an ALTER TABLE to see the second statement and its source offsets.",
    "AST",
    "core",
    0,
  ],
  [
    "postgresql-ddl-parser",
    "Online PostgreSQL DDL parser",
    "Parse PostgreSQL identity columns and constraints into a statement tree. Check the selected PostgreSQL version before pasting a dump.",
    "AST",
    "core",
    6,
  ],
  [
    "migration-risk",
    "SQL migration risk analyzer",
    "Check a proposed migration for destructive changes. The example removes a column. Restore it to see how the risk report changes.",
    "Risk",
    "diff",
    3,
  ],
  [
    "dependency-graph",
    "SQL dependency visualizer",
    "Follow direct links from a source column to a calculated value and its index. Each arrow points to the object that depends on the source.",
    "Dependencies",
    "core",
    9,
  ],
  [
    "validate-create-table",
    "CREATE TABLE validator",
    "Check table definitions for schema errors. Try replacing the indexed column with a missing name to see the diagnostic.",
    "Validate",
    "core",
    5,
  ],
];
export const titles = {
  index: "SQL DDL parsing and schema migration guides for Node.js",
  parsing: "Parse MySQL and PostgreSQL DDL in TypeScript",
  "schema-diff": "SQL schema diff and migration generator for Node.js",
  "row-schemas": "Convert MySQL and PostgreSQL CREATE TABLE to JSON Schema",
  "dependency-graph": "Analyze SQL column and index dependencies",
  "schema-builder": "Extract tables, columns and foreign keys from SQL",
};
const escape = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const block = (s) => `<pre><code>${escape(s)}</code></pre>`;
const link = (path, label) => `<a href="/sql-ddl-kit/${path}">${label}</a>`;
export const routes = [
  ...Object.values(packages).map((p) => p[0]),
  ...tools.map((t) => "tools/" + t[0]),
  ...articles.slice(0, 10).map((a) => "learn/" + a.slug),
];
function page(path, title, desc, label, body) {
  const base = "../".repeat(path.split("/").length);
  mkdirSync(root + path, { recursive: true });
  writeFileSync(
    root + path + "/index.html",
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
${metadata(title + " · SQL DDL Kit", desc, path + "/")}
<link rel="icon" href="${base}icon.svg"><link rel="stylesheet" href="${base}style.css"><link rel="stylesheet" href="${base}discovery.css">
<script type="module" src="${base}tool.js"></script></head><body>
<header class="mast"><nav class="wrap"><a class="brand" href="${base}"><img src="${base}icon.svg" width="32" alt="">SQL DDL Kit</a>${link("#tools", "Tools")} ${link("guides/", "Guides")} <a href="${repo}">GitHub</a></nav></header>
<main class="wrap detail"><div class="lead"><strong>${label}</strong><h1>${title}</h1><p>${desc}</p></div>${body}</main>
<footer class="wrap">${link("#packages", "All packages")} ${link("#recipes", "More tutorials")}</footer></body></html>`,
  );
}
function lab([slug, , , view]) {
  const dual = ["Diff", "Risk"].includes(view);
  const sql =
    "CREATE TABLE books (\n  id INT PRIMARY KEY,\n  title VARCHAR(80) NOT NULL\n);";
  let desired =
    {
      "postgresql-ddl-parser": sql.replace(
        "INT",
        "INT GENERATED ALWAYS AS IDENTITY",
      ),
      "compare-sql": sql.replace("PRIMARY KEY,", "PRIMARY KEY,\n  price INT,"),
      "migration-risk": "CREATE TABLE books (id INT PRIMARY KEY);",
      "dependency-graph":
        "CREATE TABLE sales (\n  qty INT, price INT,\n  total INT GENERATED ALWAYS AS\n    (qty * price) STORED,\n  INDEX by_total (total)\n);",
      "validate-create-table": sql.replace(
        "NOT NULL",
        "NOT NULL,\n  UNIQUE (title)",
      ),
    }[slug] ?? sql;
  return `<section class="lab" data-view="${view}"><div class="controls"><label>Target <select id="target" data-db="${slug.startsWith("postgres") ? "postgresql" : "mysql"}"></select></label><button id="reset">Reset</button><button class="primary" id="run">Run ↓</button></div>
<div class="panes">${dual ? `<label>Current SQL<textarea maxlength="50000" spellcheck="false" id="before">${sql}</textarea></label>` : ""}<label>${dual ? "Desired SQL" : "SQL input"}<textarea maxlength="50000" spellcheck="false" id="sql">${desired}</textarea></label>
<div class="answer"><b>${view}</b> <button id="copy">Copy result</button><pre id="output" role="status">Enable JavaScript to run the example locally.</pre></div></div></section><small>Runs in your browser. SQL stays on this device. No statements are executed on a server.</small>`;
}
function tutorial(a) {
  return `<article><h2>${a.heading}</h2><p>${a.intro}</p>${block(a.install)}${block(a.code)}<h2>Expected result</h2>${block(a.output)}<p>${a.review}</p>${a.extra ?? ""}</article>`;
}
export function buildDiscovery(home) {
  const directory = (id, title, links) =>
    `<section class="wrap block" id="${id}"><h2>${title}</h2><div class="links">${links.join("")}</div></section>`;
  for (const [id, [path, title, desc, guide, slug, i]] of Object.entries(
    packages,
  )) {
    const name = JSON.parse(
      readFileSync("packages/" + id + "/package.json"),
    ).name;
    const t = tools.find((t) => t[0] === slug);
    page(
      path,
      title,
      desc,
      name,
      lab(t) +
        `<article><h2>Use ${name} in your project</h2><p><a href="https://www.npmjs.com/package/${name}">View on npm ↗</a> · <a href="${repo}/tree/main/packages/${id}">Source</a> · ${link("guides/" + guide + ".html", "Read the guide")}</p><p>Node.js 22+ · MySQL and PostgreSQL · ${link("guides/compatibility.html", "Supported versions and limits")}</p></article>` +
        tutorial(articles[i]) +
        `<article>${link("tools/" + slug + "/", t[1])}</article>`,
    );
  }
  for (const t of tools) {
    const [slug, title, desc, , id, i] = t;
    const [path, , , guide] = packages[id];
    const name = id === "core" ? "sql-ddl-kit" : "sql-ddl-kit-" + id;
    page(
      "tools/" + slug,
      title,
      desc,
      "Free online tool",
      lab(t) +
        `<article><h2>Automate this in Node.js</h2>${block(articles[i].install)}<p>${link(path + "/", name)} · <a href="https://www.npmjs.com/package/${name}">npm ↗</a></p><p>${link("learn/" + articles[i].slug + "/", articles[i].title)} · ${link("guides/" + guide + ".html", "Reference")}</p><p>${articles[i].review}</p></article>`,
    );
  }
  const lessons = articles.slice(0, 10);
  for (const a of lessons) {
    const t = tools[a.tool];
    page(
      "learn/" + a.slug,
      a.title,
      a.desc,
      "Practical SQL · Node.js 22+",
      tutorial(a) +
        `<article>${link("tools/" + t[0] + "/", "Try the " + t[1])} · ${link(packages[t[4]][0] + "/", "Package details")}</article>`,
    );
  }
  return home
    .replace(
      '<section id="packages"',
      directory(
        "tools",
        "Online SQL tools",
        tools.map((t) => link("tools/" + t[0] + "/", t[1])),
      ) + '<section id="packages"',
    )
    .replace(
      "</main>",
      directory(
        "recipes",
        "Practical SQL tutorials",
        lessons.map((a) => link("learn/" + a.slug + "/", a.title)),
      ) + "</main>",
    );
}
