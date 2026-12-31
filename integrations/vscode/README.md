# SQL DDL Kit for VS Code

Inspect MySQL and PostgreSQL DDL and try MySQL statements in a disposable MyLiteDB database. Requires a trusted workspace and desktop VS Code 1.105 or newer. The extension runs in the extension host, including on the remote host in a remote workspace. It needs no database credentials.

## Try it from source

From the repository root with Node 24 or newer and the VS Code CLI on PATH, run these commands in Bash.

```sh
cd integrations
npm ci --ignore-scripts
npm test
code --new-window --extensionDevelopmentPath="$PWD/vscode"
```

Open a SQL document and paste this schema.

```sql
CREATE TABLE books (
  id INT PRIMARY KEY,
  stock INT,
  INDEX by_stock (stock)
);
```

- Expand **SQL DDL Kit** in Explorer. Click a column to jump to its definition or use its inline action to see dependency links. Try removing the stock definition but leaving the index. Check Problems for the diagnostic.
- Use the **SQL DDL Kit** submenu in the SQL editor or search the Command Palette. Choose SQL Target sets the workspace dialect and version. The default is MySQL 8.4. Turn off `ddlKit.liveValidation` for migration fragments that need an external baseline.
- Generate JSON Schema opens an unsaved JSON document for the selection or full schema.
- Save the example as `baseline.sql`. In another SQL editor, type `DROP TABLE books;` and choose Preview Migration against Baseline. Pick the saved file. Review each step and the net SQL. Compare with Baseline Schema expects the complete desired schema in the active editor. Neither operation executes SQL.
- Run SQL in MyLiteDB executes the selection or entire editor only on request. Run the example once, fork the database, then run `INSERT INTO books VALUES (1, 4); SELECT * FROM books;`. Switch back to seed via the status bar and select again to see the empty original.

Fixtures live only in this extension host. Reset discards the active fixture's contents. Close removes the fixture. Reloading or a runtime worker timeout discards all fixtures. Limits include eight fixtures, ten seconds per worker request, 128,000 characters per input and up to 100 displayed rows across the last 20 statements. Earlier statements may have run if a later operation fails. Verify production behavior separately, including locks and server compatibility.

## Verification

`npm test` builds and tests the worker, WASM and HTML reports. Run the extension host smoke test from `integrations` with an isolated profile.

```sh
code --new-window --disable-extensions --skip-welcome --user-data-dir="$(mktemp -d)" --extensionDevelopmentPath="$PWD/vscode" --extensionTestsPath="$PWD/test/extension-host.cjs"
```

To package locally after testing, run `vsce package --no-dependencies` inside `integrations/vscode` with the VS Code packaging CLI installed. The bundle includes the WASM binary and notices.
