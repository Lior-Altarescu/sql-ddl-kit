import * as v from "vscode";
import { EditorRunner } from "./editor-runner.js";
import { panel, graphView, riskView, resultView } from "./panels.js";
import type {
  catalog,
  validate,
  compare,
  analyze,
  dependencies,
} from "./schema.js";
import type { Session } from "./session.js";
type Tables = ReturnType<typeof catalog>;
type Report = ReturnType<typeof validate> & { tables: Tables };
class Entry extends v.TreeItem {
  constructor(
    public table: string,
    public column: string | undefined,
    line: number,
    uri: v.Uri,
    public children: Entry[] = [],
  ) {
    super(
      column ?? table,
      column
        ? v.TreeItemCollapsibleState.None
        : v.TreeItemCollapsibleState.Expanded,
    );
    this.contextValue = column ? "column" : "table";
    this.iconPath = new v.ThemeIcon(column ? "symbol-field" : "table");
    this.command = {
      command: "vscode.open",
      title: "Show definition",
      arguments: [uri, { selection: new v.Range(line - 1, 0, line - 1, 0) }],
    };
  }
}
export function activate(ctx: v.ExtensionContext) {
  const add = (...items: v.Disposable[]) => ctx.subscriptions.push(...items);
  const diag = v.languages.createDiagnosticCollection("SQL DDL Kit");
  const changed = new v.EventEmitter<void>();
  let roots: Entry[] = [];
  const tree = v.window.createTreeView("ddlKit.schema", {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: (n: Entry) => n,
      getChildren: (n?: Entry) => (n ? n.children : roots),
    },
  });
  const status = v.window.createStatusBarItem(v.StatusBarAlignment.Right, 20);
  status.command = "ddlKit.select";
  let active = "seed";
  const databases = new Map<string, string>();
  const conf = () => v.workspace.getConfiguration("ddlKit");
  function target() {
    const [dialect, version] = conf().get("target", "mysql/8.4").split("/");
    return { dialect, version };
  }
  function updateStatus() {
    const t = target();
    status.text =
      "$(database) " +
      t.dialect +
      " " +
      t.version +
      (t.dialect === "mysql" ? " · " + active : "");
    status.tooltip = "SQL DDL Kit · Choose a local database";
    if (v.window.activeTextEditor?.document.languageId === "sql") status.show();
    else status.hide();
  }
  const analysis = new EditorRunner();
  const runtime = new EditorRunner(() => {
    databases.clear();
    active = "seed";
    updateStatus();
  });
  add(diag, changed, tree, status, analysis, runtime);
  let generation = 0,
    timer: NodeJS.Timeout | undefined;
  const current = () => {
    const e = v.window.activeTextEditor;
    if (!e || e.document.languageId !== "sql")
      throw Error("Open a SQL document first.");
    return e;
  };
  function show(title: string, body: string) {
    const p = v.window.createWebviewPanel(
      "ddlKit.report",
      title,
      { viewColumn: v.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: false, localResourceRoots: [] },
    );
    p.webview.html = panel(title, body);
  }
  async function refresh(force = false) {
    const ticket = ++generation;
    const doc = v.window.activeTextEditor?.document;
    updateStatus();
    diag.clear();
    roots = [];
    changed.fire();
    if (!doc || doc.languageId !== "sql" || !doc.getText().trim()) {
      tree.message = "Open a SQL schema to inspect tables.";
      return;
    }
    const sql = doc.getText();
    if (
      !force &&
      (!conf().get("liveValidation", true) ||
        !/(?:^|\s)(?:create|alter|drop|truncate|rename)\s/i.test(sql))
    ) {
      tree.message = "Run Validate Schema on a complete DDL document.";
      return;
    }
    try {
      const report = await analysis.call<Report>("live", {
        schema: sql,
        ...target(),
      });
      if (ticket !== generation || doc.isClosed) return;
      const issues = report.issues.map((i) => {
        const line = Math.min(doc.lineCount - 1, Math.max(0, i.line - 1));
        const col = Math.min(
          doc.lineAt(line).text.length,
          Math.max(0, i.column - 1),
        );
        const d = new v.Diagnostic(
          new v.Range(line, col, line, col + 1),
          i.message,
          i.severity === "error"
            ? v.DiagnosticSeverity.Error
            : v.DiagnosticSeverity.Warning,
        );
        d.source = "SQL DDL Kit";
        d.code = i.code;
        return d;
      });
      diag.set(doc.uri, issues);
      roots = report.tables.map(
        (t) =>
          new Entry(
            t.name,
            undefined,
            t.line,
            doc.uri,
            t.columns.map((c) => {
              const entry = new Entry(t.name, c.name, c.line, doc.uri);
              entry.description = c.type;
              return entry;
            }),
          ),
      );
      tree.message =
        report.valid === true && report.complete
          ? roots.length
            ? undefined
            : "No tables found."
          : "Check Problems for invalid or incomplete DDL.";
      changed.fire();
      if (force)
        void v.window.showInformationMessage(
          tree.message ?? "Schema validated · " + roots.length + " tables",
        );
      return report;
    } catch (e) {
      if (ticket === generation) tree.message = String(e);
      if (force) throw e;
    }
  }
  function schedule() {
    generation++;
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 350);
  }
  add(
    v.window.onDidChangeActiveTextEditor(schedule),
    v.workspace.onDidChangeTextDocument((e) => {
      if (e.document === v.window.activeTextEditor?.document) schedule();
    }),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("ddlKit")) schedule();
    }),
    {
      dispose() {
        generation++;
        clearTimeout(timer);
      },
    },
  );
  function command(id: string, run: (node?: Entry) => unknown) {
    add(
      v.commands.registerCommand("ddlKit." + id, async (node) => {
        try {
          return await run(node);
        } catch (e) {
          void v.window.showErrorMessage(
            "SQL DDL Kit: " + (e instanceof Error ? e.message : String(e)),
          );
          return undefined;
        }
      }),
    );
  }
  command("validate", () => {
    clearTimeout(timer);
    return refresh(true);
  });
  command("target", async () => {
    const selected = await v.window.showQuickPick(
      [
        "mysql/8.4",
        "mysql/9.7",
        "mysql/26.7",
        "mysql/26.10",
        "postgresql/18",
        "postgresql/19",
      ],
      { title: "Choose the workspace SQL target" },
    );
    if (selected)
      await conf().update("target", selected, v.ConfigurationTarget.Workspace);
  });
  command("dependencies", async (node) => {
    const schema = current().document.getText();
    const settings = target();
    let table = node?.table,
      column = node?.column;
    if (!table || !column) {
      const { tables } = await analysis.call<{ tables: Tables }>("catalog", {
        schema,
        ...settings,
      });
      const selected = await v.window.showQuickPick(
        tables.flatMap((t) =>
          t.columns.map((c) => ({
            label: t.name + "." + c.name,
            table: t.name,
            column: c.name,
          })),
        ),
        { title: "Trace a column" },
      );
      if (!selected) return;
      table = selected.table;
      column = selected.column;
    }
    const graph = await analysis.call<ReturnType<typeof dependencies>>(
      "find_dependencies",
      { schema, table, column, ...settings },
    );
    show("Dependencies · " + table + "." + column, graphView(graph));
    return graph;
  });
  command("json", async () => {
    const editor = current();
    const schema = editor.document.getText(
      editor.selection.isEmpty ? undefined : editor.selection,
    );
    const result = await analysis.call<{ schemas: Record<string, unknown> }>(
      "generate_json_schema",
      { schema, ...target() },
    );
    const values = Object.values(result.schemas);
    const doc = await v.workspace.openTextDocument({
      language: "json",
      content: JSON.stringify(
        values.length === 1 ? values[0] : result.schemas,
        null,
        2,
      ),
    });
    await v.window.showTextDocument(doc, v.ViewColumn.Beside);
    return result.schemas;
  });
  for (const mode of ["compare", "migration"])
    command(mode, async () => {
      const editor = current();
      const text = editor.document.getText(
        mode === "migration" && !editor.selection.isEmpty
          ? editor.selection
          : undefined,
      );
      const settings = target();
      const picked = await v.window.showOpenDialog({
        canSelectMany: false,
        filters: { SQL: ["sql"] },
        title: "Choose the current schema (baseline)",
      });
      if (!picked?.length) return;
      const before = (await v.workspace.openTextDocument(picked[0])).getText();
      const plan =
        mode === "compare"
          ? await analysis.call<ReturnType<typeof compare>>("compare_schemas", {
              before,
              after: text,
              ...settings,
            })
          : await analysis.call<ReturnType<typeof analyze>>(
              "analyze_migration",
              { schema: before, sql: text, ...settings },
            );
      show(
        mode === "compare" ? "Schema comparison" : "Migration preview",
        riskView(plan),
      );
      return plan;
    });
  async function ensure() {
    const { dialect, version } = target();
    if (dialect !== "mysql")
      throw Error("MyLiteDB execution requires a MySQL target.");
    if (databases.has(active) && databases.get(active) !== version)
      throw Error(
        "Reset this database or switch back to MySQL " + databases.get(active),
      );
    if (!databases.has(active)) {
      await runtime.call("create_database", { databaseId: active, version });
      databases.set(active, version);
    }
    return active;
  }
  command("run", async () => {
    const e = current();
    const sql = e.document.getText(
      e.selection.isEmpty ? undefined : e.selection,
    );
    const databaseId = await ensure();
    const result = await runtime.call<ReturnType<Session["execute"]>>(
      "execute_sql",
      { databaseId, sql },
    );
    show("MyLiteDB · " + databaseId, resultView(result));
    return result;
  });
  command("fork", async () => {
    const databaseId = await ensure();
    let n = 1;
    while (databases.has("fork-" + n)) n++;
    const newId = "fork-" + n;
    await runtime.call("fork_database", { databaseId, newId });
    databases.set(newId, databases.get(databaseId)!);
    active = newId;
    updateStatus();
    return newId;
  });
  command("select", async () => {
    if (!databases.size) return v.commands.executeCommand("ddlKit.target");
    const id = await v.window.showQuickPick([...databases.keys()], {
      title: "Choose the active MyLiteDB fixture",
    });
    if (id) {
      active = id;
      updateStatus();
    }
  });
  for (const mode of ["reset", "close"])
    command(mode, async () => {
      const id = active;
      if (!databases.has(id)) return;
      if (
        (await v.window.showWarningMessage(
          "Discard all local data in " + id + "?",
          { modal: true },
          "Discard",
        )) !== "Discard"
      )
        return;
      await runtime.call("close_database", { databaseId: id });
      databases.delete(id);
      if (mode === "close") active = databases.keys().next().value ?? "seed";
      updateStatus();
    });
  schedule();
}
