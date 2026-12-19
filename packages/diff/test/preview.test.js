import test from "node:test";
import assert from "node:assert/strict";
import { previewDDL } from "../dist/analysis.js";
for (const target of [
  { dialect: "mysql", version: "26.10" },
  { dialect: "postgresql", version: "19" },
]) {
  test(target.dialect + " DDL preview", () => {
    const a = "CREATE TABLE docs(id INT PRIMARY KEY);";
    const b =
      "CREATE TABLE docs(id INT PRIMARY KEY, flag INT); CREATE INDEX by_flag ON docs(flag);";
    const preview = (x, y) => previewDDL(x, y, target);
    for (const [from, to] of [
      [b, a],
      [b, b.replaceAll("flag", "renamed")],
      [b, b.replace("flag INT", "flag VARCHAR(5)")],
      [a, b.replace("flag INT", "flag INT NOT NULL")],
      [a, b.replace("CREATE INDEX", "CREATE UNIQUE INDEX")],
      [a, ""],
    ]) {
      const ddl = previewDDL(from, to, target);
      assert.ok(ddl);
      assert.equal(previewDDL(from + ddl, to, target), "");
    }
    assert.equal(previewDDL(a, b, target), preview(a, b));
    assert.equal(previewDDL(b + preview(b, a), a, target), "");
    for (const to of [
      b.replace("id INT PRIMARY KEY, flag INT", "flag INT, id INT PRIMARY KEY"),
      b + "CREATE VIEW v AS SELECT id FROM docs;",
    ]) {
      if (to.includes("VIEW")) assert.match(preview(b, to), /CREATE VIEW/);
      else if (target.dialect === "mysql")
        assert.match(preview(b, to), /MODIFY COLUMN/);
      else assert.throws(() => preview(b, to), /manual review/);
    }
    assert.equal(preview(a, a), "");
    assert.match(preview(a, b), /ADD COLUMN.*\nCREATE INDEX/);
    assert.match(preview(b, a), /DROP INDEX.*\nALTER TABLE .* DROP COLUMN/);
    assert.match(
      preview(a, b.replace("flag INT", "flag VARCHAR(10)")),
      /VARCHAR/,
    );
    assert.match(
      preview(b, b.replace("flag INT", "flag BIGINT")),
      /MODIFY COLUMN|ALTER COLUMN/,
    );
    assert.match(preview(a, a + "CREATE TABLE other(id INT);"), /CREATE TABLE/);
    assert.match(preview(a + "CREATE TABLE other(id INT);", a), /DROP TABLE/);
    const inline = preview(
      a,
      "CREATE TABLE docs(id INT PRIMARY KEY, UNIQUE(id));",
    );
    if (target.dialect === "postgresql") assert.equal(inline, "");
    else assert.match(inline, /ADD UNIQUE/);
    assert.match(
      preview(a, a + "ALTER TABLE docs ADD UNIQUE (id);"),
      /ADD UNIQUE/,
    );
  });
}
