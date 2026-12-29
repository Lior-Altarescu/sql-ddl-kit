// GitHub renders relative Markdown links. Pages serves HTML under /sql-ddl-kit/guides/.
import assert from "node:assert/strict";
import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const stage = "dist/guide-source";
const output = "dist/pages/guides";
const github = "https://github.com/Lior-Altarescu/sql-ddl-kit/blob/main/";
const pages = readdirSync("docs").filter((name) => name.endsWith(".md"));
const html = (name) =>
  name === "README.md" ? "index.html" : name.slice(0, -3) + ".html";

function prepare() {
  cpSync("docs", stage, { recursive: true });
  for (const name of pages) {
    const source = readFileSync("docs/" + name, "utf8");
    const converted = source
      .replaceAll("](../", "](" + github)
      .replace(/\]\(([\w.-]+\.md)(?=[)#])/g, (_, file) => {
        assert(pages.includes(file), name + " links to " + file);
        return "](" + html(file);
      })
      .replaceAll("<details>", '<details markdown="1">');
    writeFileSync(stage + "/" + name, converted);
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
    assert(body.includes('id="article"'), file + " missing guide layout");
  }
  files.set("/sql-ddl-kit/", readFileSync("dist/pages/index.html", "utf8"));
  let count = 0;
  for (const [file, body] of files) {
    for (const [, href] of body.matchAll(/<a\s[^>]*?href=["']([^"']+)["']/gi)) {
      const link = new URL(href, new URL(file, site));
      if (link.origin !== site.origin) continue;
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
  }
  assert(count >= pages.length, "Missing guide navigation");
  console.log(pages.length, "rendered guides and", count, "links checked");
}

if (process.argv[2] === "verify") verify();
else prepare();
