import { versions, examples } from "./examples.js";
const get = (id) => document.getElementById(id);
const db = get("db"),
  version = get("version"),
  sql = get("sql"),
  output = get("output"),
  status = get("status"),
  copy = get("copy");
let side = "desired",
  view = "Schema",
  docs = {},
  worker,
  timeout,
  result = "",
  dirty = false;
const add = (parent, tag, text) => {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
};
function paint() {
  const pre = get("paint");
  pre.replaceChildren();
  const pattern =
    /'(?:''|[^'])*'|--[^\n]*|\b(?:INT|BIGINT|VARCHAR|DECIMAL|TIMESTAMP|TEXT|BOOLEAN|JSONB?|CREATE|TABLE|PRIMARY|KEY|NOT|NULL|REFERENCES|DEFAULT|UNIQUE|CHECK|ALTER|ADD|COLUMN|GENERATED|ALWAYS|AS|IDENTITY|AUTO_INCREMENT|STORED|FOREIGN)\b/gi;
  let offset = 0;
  for (const m of sql.value.matchAll(pattern)) {
    pre.append(sql.value.slice(offset, m.index));
    add(
      pre,
      /^('|--)/.test(m[0])
        ? "em"
        : /^(INT|BIGINT|VARCHAR|DECIMAL|TIMESTAMP|TEXT|BOOLEAN|JSONB?)$/i.test(
              m[0],
            )
          ? "i"
          : "b",
      m[0],
    );
    offset = m.index + m[0].length;
  }
  pre.append(sql.value.slice(offset) + "\n");
  sql.onscroll();
  get("position").textContent = sql.value.split("\n").length + " lines";
}
sql.onscroll = () => {
  get("paint").scrollTo(sql.scrollLeft, sql.scrollTop);
};
function cancel(stop = true) {
  clearTimeout(timeout);
  if (stop || copy.disabled) {
    worker?.terminate();
    worker = null;
  }
  copy.disabled = true;
  copy.textContent = "Copy result";
  output.replaceChildren();
}
function render({ value, error, risk }) {
  clearTimeout(timeout);
  output.classList.toggle("error", !!error);
  result =
    error ??
    (typeof value === "string" ? value : JSON.stringify(value, null, 2));
  copy.disabled = false;
  status.textContent = error
    ? "Check SQL"
    : view === "Schema"
      ? value.length + (value.length === 1 ? " table" : " tables")
      : view === "Diff"
        ? "Migration preview"
        : "Ready";
  if (error || view !== "Schema") {
    add(output, "pre", result);
    for (const reason of new Set(risk)) add(output, "p", reason);
  } else {
    if (!value.length) add(output, "p", "No tables in this schema.");
    for (const t of value) {
      add(output, "h3", t.name);
      const table = add(output, "table", "");
      table.setAttribute("aria-label", t.name);
      for (const c of t.columns) {
        const row = table.insertRow();
        row.insertCell().textContent = c.name;
        row.insertCell().textContent = c.type;
      }
    }
  }
}
function run() {
  cancel(false);
  status.textContent = "Analyzing…";
  const w = (worker ??= new Worker("./worker.js", { type: "module" }));
  w.onmessage = (e) => {
    if (worker === w) render(e.data);
  };
  w.onerror = () => {
    if (worker === w)
      render({
        error: "Could not load the SQL tools. Reload this page and try again.",
      });
  };
  timeout = setTimeout(() => {
    cancel();
    render({ error: "Analysis timed out. Try a smaller definition." });
  }, 15000);
  w.postMessage({
    ...docs,
    view,
    target: {
      dialect: db.value,
      version: version.value,
      maxInputLength: 50000,
      maxTokens: 15000,
    },
  });
}
function selectSide(next) {
  side = next;
  for (const key of ["desired", "current"])
    get(key).setAttribute("aria-pressed", key === side);
  sql.value = docs[side];
  sql.setAttribute("aria-label", get(side).textContent);
  paint();
}
function selectView(name) {
  view = name;
  for (const b of get("tabs").children)
    b.setAttribute("aria-pressed", b.textContent === view);
  if (view !== "Diff" && side === "current") selectSide("desired");
  run();
}
function load() {
  docs = examples(db.value)[get("example").selectedIndex];
  dirty = false;
  selectSide("desired");
  selectView("Schema");
}
function changeDb() {
  version.replaceChildren(...versions[db.value].map((v) => new Option(v, v)));
  if (!dirty) load();
  else run();
}
sql.oninput = () => {
  dirty = true;
  docs[side] = sql.value;
  paint();
  cancel();
  status.textContent = "Edited · Run to refresh";
};
get("run").onclick = run;
get("reset").onclick = load;
get("example").onchange = load;
db.onchange = changeDb;
version.onchange = run;
get("current").onclick = () => {
  selectSide("current");
  selectView("Diff");
};
get("desired").onclick = () => selectSide("desired");
for (const b of get("tabs").children)
  b.onclick = () => selectView(b.textContent);
document.querySelector("kbd").textContent = /Mac/.test(navigator.platform)
  ? "⌘ ↵"
  : "Ctrl ↵";
sql.onkeydown = (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    run();
  }
};
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(result);
    copy.textContent = "Copied";
  } catch {
    status.textContent = "Clipboard unavailable";
  }
};
changeDb();
