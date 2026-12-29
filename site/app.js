import { versions, examples } from "./examples.js";
const get = (id) => document.getElementById(id);
const db = get("db"),
  version = get("version"),
  sql = get("sql"),
  before = get("before"),
  output = get("output"),
  status = get("status"),
  copy = get("copy");
let view = "Schema",
  previous = "Schema",
  hasBaseline = false,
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
function editor(input, pre, position) {
  function paint() {
    pre.replaceChildren();
    const pattern =
      /'(?:''|[^'])*'|--[^\n]*|\b(?:INT|BIGINT|VARCHAR|DECIMAL|TIMESTAMP|TEXT|BOOLEAN|JSONB?|CREATE|TABLE|PRIMARY|KEY|NOT|NULL|REFERENCES|DEFAULT|UNIQUE|CHECK|ALTER|ADD|COLUMN|GENERATED|ALWAYS|AS|IDENTITY|AUTO_INCREMENT|STORED|FOREIGN)\b/gi;
    let offset = 0;
    for (const m of input.value.matchAll(pattern)) {
      pre.append(input.value.slice(offset, m.index));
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
    pre.append(input.value.slice(offset) + "\n");
    input.onscroll();
    position.textContent = input.value.split("\n").length + " lines";
  }
  input.onscroll = () => pre.scrollTo(input.scrollLeft, input.scrollTop);
  input.oninput = () => {
    dirty = true;
    paint();
    cancel();
    status.textContent = "Edited · Run to refresh";
  };
  input.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      runAndReveal();
    }
  };
  return paint;
}
const paintDesired = editor(sql, get("paint"), get("position"));
const paintCurrent = editor(
  before,
  get("before-paint"),
  get("before-position"),
);
function cancel() {
  // Only interrupt outstanding work. An idle worker can reuse its loaded modules.
  if (timeout !== undefined) {
    clearTimeout(timeout);
    timeout = undefined;
    worker?.terminate();
    worker = null;
  }
  copy.disabled = true;
  copy.textContent = "Copy result";
  output.replaceChildren();
}
function render({ value, error, risk, columns }) {
  clearTimeout(timeout);
  timeout = undefined;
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
    if (columns?.length) {
      const list = add(output, "ul", "");
      list.className = "changes";
      for (const { action, name } of columns) {
        const item = add(list, "li", "");
        item.className = action.toLowerCase();
        add(item, "strong", action + " ");
        add(item, "code", name);
      }
    }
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
  cancel();
  status.textContent = "Analyzing…";
  const w = (worker ??= new Worker("./worker.js", { type: "module" }));
  w.onmessage = (e) => {
    if (worker === w) render(e.data);
  };
  w.onerror = () => {
    if (worker === w) {
      worker = null;
      render({
        error: "Could not load the SQL tools. Reload this page and try again.",
      });
    }
  };
  timeout = setTimeout(() => {
    cancel();
    render({ error: "Analysis timed out. Try a smaller definition." });
  }, 15000);
  w.postMessage({
    desired: sql.value,
    current: before.value,
    view,
    target: {
      dialect: db.value,
      version: version.value,
      maxInputLength: 50000,
      maxTokens: 15000,
    },
  });
}
function selectView(name) {
  view = name;
  const comparing = view === "Diff";
  get("compare").setAttribute("aria-pressed", comparing);
  get("compare").textContent = comparing
    ? "Back to single schema"
    : "Compare schemas";
  get("workspace").classList.toggle("comparing", comparing);
  for (const id of ["baseline", "direction", "migration"])
    get(id).hidden = !comparing;
  get("tabs").hidden = comparing;
  get("input-label").textContent = comparing
    ? "Desired SQL · after"
    : "SQL input";
  for (const b of get("tabs").children)
    b.setAttribute("aria-pressed", b.textContent.trim() === view);
  run();
}
function load() {
  const sample = examples(db.value)[0];
  sql.value = sample.desired;
  before.value = sample.current;
  paintDesired();
  paintCurrent();
  dirty = false;
  hasBaseline = view === "Diff";
  run();
}
function changeDb() {
  version.replaceChildren(...versions[db.value].map((v) => new Option(v, v)));
  if (!dirty) load();
  else run();
}
function reveal() {
  const heading = get("migration");
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start" });
}
function runAndReveal() {
  run();
  if (view === "Diff" && matchMedia("(max-width: 890px)").matches) reveal();
}
get("jump").onclick = reveal;
get("rerun").onclick = get("run").onclick = runAndReveal;
get("reset").onclick = load;
get("compare").onclick = () => {
  if (view === "Diff") selectView(previous);
  else {
    // Start custom comparisons from the user's SQL, never an unrelated sample.
    if (dirty && !hasBaseline) {
      before.value = sql.value;
      paintCurrent();
    }
    hasBaseline = true;
    previous = view;
    selectView("Diff");
  }
};
db.onchange = changeDb;
version.onchange = run;
for (const b of get("tabs").children)
  b.onclick = () => selectView(b.textContent.trim());
document.querySelector("kbd").textContent = /Mac/.test(navigator.platform)
  ? "⌘ ↵"
  : "Ctrl ↵";
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(result);
    copy.textContent = "Copied";
  } catch {
    status.textContent = "Clipboard unavailable";
  }
};
changeDb();

let copied;
get("install").onclick = async () => {
  const command = get("install").querySelector("code");
  const state = get("copy-state");
  try {
    await navigator.clipboard.writeText(command.textContent);
    state.textContent = "Copied";
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren(command);
    state.textContent = "Select and copy the command";
  }
  clearTimeout(copied);
  copied = setTimeout(() => {
    state.textContent = "";
  }, 2200);
};
