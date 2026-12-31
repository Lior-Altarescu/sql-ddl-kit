import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { panel, resultView, graphView, riskView } from "../dist/panels.js";
test(
  "bundled editor worker, WASM fixtures and scriptless reports",
  { timeout: 15000 },
  async (t) => {
    const worker = new Worker(
      new URL("../vscode/dist/worker.cjs", import.meta.url),
    );
    t.after(() => worker.terminate());
    async function call(name, args) {
      worker.postMessage({ name, args });
      const [{ result, error }] = await once(worker, "message");
      assert.equal(error, undefined);
      return result;
    }
    const schema =
      "CREATE TABLE books(id INT PRIMARY KEY, stock INT, INDEX by_stock(stock));";
    assert.equal((await call("live", { schema })).tables[0].name, "books");
    assert.equal(
      (await call("live", { schema: "CREATE TABLE books(" })).valid,
      false,
    );
    const graph = await call("find_dependencies", {
      schema,
      table: "books",
      column: "stock",
    });
    assert.match(graphView(graph), /by_stock/);
    const plan = await call("analyze_migration", {
      schema,
      sql: "DROP TABLE books;",
    });
    assert.match(riskView(plan), /critical/);
    await call("create_database", { databaseId: "seed", sql: schema });
    await call("fork_database", { databaseId: "seed", newId: "copy" });
    const data = await call("execute_sql", {
      databaseId: "copy",
      sql: "SELECT '<img src=x>' AS stock;",
    });
    const html = panel("<script>", resultView(data));
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /<script|<img/);
    assert.match(html, /default-src 'none'/);
  },
);
