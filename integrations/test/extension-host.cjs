const v = require("vscode");
const assert = require("node:assert/strict");
exports.run = async function () {
  const ext = v.extensions.getExtension("sql-ddl-kit.sql-ddl-kit-vscode");
  assert(ext);
  await ext.activate();
  const open = async (content) =>
    v.window.showTextDocument(
      await v.workspace.openTextDocument({ language: "sql", content }),
      v.ViewColumn.One,
    );
  const call = (id, ...args) =>
    v.commands.executeCommand("ddlKit." + id, ...args);
  const doc = await open("CREATE TABLE books(id INT PRIMARY KEY, stock INT);");
  const report = await call("validate");
  assert.equal(report?.valid, true, "valid schema");
  assert.equal(report.tables[0].name, "books");
  assert.ok(
    (await call("dependencies", { table: "books", column: "id" }))?.source,
    "dependencies",
  );
  assert.equal((await call("run"))?.statementCount, 1, "create table");
  assert.equal(await call("fork"), "fork-1");
  await open("SELECT * FROM books;");
  assert.deepEqual((await call("run"))?.results[0].rows, []);
  await v.window.showTextDocument(doc.document, v.ViewColumn.One);
  assert.ok((await call("json"))?.books, "JSON schema");
  const bad = await open("CREATE TABLE books (id INT, INDEX by_stock(stock));");
  for (
    let i = 0;
    i < 50 && !v.languages.getDiagnostics(bad.document.uri).length;
    i++
  )
    await new Promise((r) => setTimeout(r, 100));
  assert.ok(
    v.languages
      .getDiagnostics(bad.document.uri)
      .some((d) => d.source === "SQL DDL Kit"),
    "live diagnostics",
  );
  console.log("Editor tests passed");
};
