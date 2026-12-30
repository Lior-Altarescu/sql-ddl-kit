import { versions } from "./examples.js";
const lab = document.querySelector(".lab");
if (lab) setup(lab);
function setup(lab) {
  const get = (id) => document.getElementById(id);
  const target = get("target"),
    sql = get("sql"),
    before = get("before"),
    out = get("output"),
    copy = get("copy");
  for (const [db, vs] of Object.entries(versions))
    for (const v of vs)
      target.add(
        new Option(
          (db === "mysql" ? "MySQL" : "PostgreSQL") + " " + v,
          db + "/" + v,
        ),
      );
  const initial = target.dataset.db + "/" + versions[target.dataset.db][0];
  let worker, timer;
  function run() {
    worker?.terminate();
    clearTimeout(timer);
    copy.disabled = true;
    copy.textContent = "Copy result";
    out.textContent = "Analyzing…";
    const [dialect, version] = target.value.split("/");
    const w = (worker = new Worker(new URL("./worker.js", import.meta.url), {
      type: "module",
    }));
    function finish(text, error = false) {
      if (worker !== w) return;
      clearTimeout(timer);
      w.terminate();
      worker = null;
      out.textContent = text;
      copy.disabled = error;
    }
    w.onerror = () =>
      finish("Could not load SQL tools. Reload to retry.", true);
    w.onmessage = ({ data: { error, value, risk } }) =>
      finish(
        error ??
          (typeof value === "string"
            ? value + (risk?.length ? "\n\n" + risk.join("\n") : "")
            : JSON.stringify(value, null, 2)),
        !!error,
      );
    timer = setTimeout(
      () => finish("Timed out. Try a smaller input.", true),
      15000,
    );
    w.postMessage({
      view: lab.dataset.view,
      current: before?.value ?? "",
      desired: sql.value,
      target: { dialect, version, maxInputLength: 50000, maxTokens: 15000 },
    });
  }
  function reset() {
    target.value = initial;
    sql.value = sql.defaultValue;
    if (before) before.value = before.defaultValue;
    run();
  }
  get("run").onclick = target.onchange = run;
  get("reset").onclick = reset;
  lab.oninput = (e) => {
    if (e.target.tagName === "TEXTAREA") {
      worker?.terminate();
      worker = null;
      clearTimeout(timer);
      out.textContent = "Run to refresh the result.";
      copy.disabled = true;
    }
  };
  lab.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      run();
    }
  };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(out.textContent);
      copy.textContent = "Copied";
    } catch {
      window.getSelection().selectAllChildren(out);
      copy.textContent = "Select and copy";
    }
  };
  reset();
}
