import type { dependencies, compare, analyze } from "./schema.js";
import type { Session } from "./session.js";
const esc = (v: unknown) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function panel(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
body{max-width:980px;margin:0 auto;padding:1.5rem;color:var(--vscode-editor-foreground);background:var(--vscode-editor-background)}
h1{font-size:1.55rem}h2{margin-top:2rem;font-size:1.12rem}p,li{line-height:1.65}
table{width:100%;border-collapse:collapse;text-align:left;font-family:var(--vscode-editor-font-family)}
th,td{border-bottom:1px solid var(--vscode-panel-border);padding:.6rem;max-width:40ch;overflow-wrap:anywhere;vertical-align:top}
pre,.flow{padding:1rem;border:1px solid var(--vscode-panel-border);border-radius:6px;background:var(--vscode-textCodeBlock-background);white-space:pre-wrap;overflow-wrap:anywhere}
.flow{display:flex;align-items:center;gap:.8rem;margin:.5rem 0;font-family:var(--vscode-editor-font-family)}
.flow span{flex:1}.flow b{color:var(--vscode-textLink-foreground);font-size:1.5rem}
strong{color:var(--vscode-textLink-foreground)}.critical,.high{color:var(--vscode-editorWarning-foreground)}
</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`;
}
export function graphView(g: ReturnType<typeof dependencies>) {
  const nodes = new Map(
    [g.source, ...g.upstream, ...g.downstream].map((n) => [
      n.id,
      esc(n.kind + " · " + [...n.table, n.name].join(".")),
    ]),
  );
  return (
    "<p>" +
    g.upstream.length +
    " upstream · " +
    g.downstream.length +
    " downstream. Arrows point to consumers.</p>" +
    (g.edges
      .map(
        (edge) =>
          `<div class="flow"><span>${nodes.get(edge.from)}</span><b>→</b><span>${nodes.get(edge.to)}</span></div>`,
      )
      .join("") || "<p>No linked objects found.</p>")
  );
}
export function resultView(r: ReturnType<Session["execute"]>) {
  return (
    "<p>" +
    r.statementCount +
    " statements" +
    (r.truncated
      ? " · Results limited to the last 20 statements and 100 rows"
      : "") +
    "</p>" +
    r.results
      .map((x) => {
        if (!x.rows)
          return (
            "<p>Affected rows: " +
            esc("affectedRows" in x ? x.affectedRows : 0) +
            "</p>"
          );
        const keys = Object.keys(x.rows[0] ?? {});
        return (
          "<h2>" +
          x.rows.length +
          " rows shown</h2><table><thead><tr>" +
          keys.map((k) => "<th>" + esc(k) + "</th>").join("") +
          "</tr></thead><tbody>" +
          x.rows
            .map(
              (row) =>
                "<tr>" +
                keys
                  .map(
                    (k) =>
                      "<td>" +
                      esc(
                        typeof row[k] === "object"
                          ? JSON.stringify(row[k])
                          : row[k],
                      ) +
                      "</td>",
                  )
                  .join("") +
                "</tr>",
            )
            .join("") +
          "</tbody></table>"
        );
      })
      .join("")
  );
}
export function riskView(
  plan: ReturnType<typeof compare> | ReturnType<typeof analyze>,
) {
  const changes = (items: ReturnType<typeof compare>["risk"]["changes"]) =>
    items
      .map(
        (c) =>
          "<li><strong>" +
          esc(c.level) +
          "</strong> " +
          esc(
            [c.kind, c.object, ...(c.table ?? []), ...(c.name ?? [])].join(" "),
          ) +
          "<br>" +
          esc(c.reasons.join(" ")) +
          "</li>",
      )
      .join("");
  const steps =
    "steps" in plan
      ? plan.steps
          .map(
            (s) =>
              "<h2>Line " +
              s.line +
              " · " +
              esc(s.kind) +
              " · " +
              esc(s.level) +
              "</h2><ul>" +
              changes(s.changes) +
              "</ul>",
          )
          .join("")
      : "<ul>" + changes(plan.risk.changes) + "</ul>";
  return (
    '<p>Risk <strong class="' +
    esc(plan.risk.level) +
    '">' +
    esc(plan.risk.level ?? "none") +
    "</strong>" +
    (plan.reviewRequired ? " · Manual review required" : "") +
    "</p>" +
    steps +
    "<h2>Net SQL · preview only</h2><pre>" +
    esc(
      plan.sql ||
        (plan.identical ? "No net schema change" : "Manual review required"),
    ) +
    "</pre><p>Intermediate steps can still change data. Verify locks and compatibility on the real target.</p>"
  );
}
