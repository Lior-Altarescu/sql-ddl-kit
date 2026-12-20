// One process group per version. Never share a server across different images.
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL(".", import.meta.url));
export const suites =
  "servers advanced paths semantic inference settings commerce catalog postgis real complex large".split(
    " ",
  );
const singles = [
  "migrations",
  "partition",
  "constraints",
  "strict",
  "table-changes",
];
export function plan(names, targets) {
  for (const name of names)
    if (![...suites, ...singles].includes(name))
      throw Error("Unknown database suite: " + name);
  const jobs = [];
  for (const { dialect, version } of targets) {
    const pg = dialect === "postgresql";
    const image = (pg ? "postgres" : "mysql") + ":" + version;
    const reusable = [];
    const tasks = [];
    for (const name of names) {
      if (!pg && ["catalog", "postgis"].includes(name)) continue;
      if (["semantic", "inference"].includes(name)) {
        if (!reusable.length) tasks.push(reusable);
        reusable.push(name);
      } else tasks.push([name]);
    }
    if (tasks.length) jobs.push({ image, tasks });
  }
  return jobs;
}
export async function run(names) {
  const { expressionTargets } = await import("./expression-targets.js");
  const jobs = plan(names, expressionTargets);
  const workers = Number(
    process.env.KIT_JOBS ?? Math.min(6, availableParallelism()),
  );
  if (!Number.isInteger(workers) || workers < 1 || workers > 6)
    throw Error("KIT_JOBS must be 1 to 6");
  const children = new Set();
  let cancelled = false;
  function cancel() {
    if (cancelled) return;
    cancelled = true;
    for (const child of children)
      if (child.pid)
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch (e) {
          if (e.code !== "ESRCH") throw e;
        }
  }
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  async function worker() {
    while (jobs.length && !cancelled) {
      const { image, tasks } = jobs.shift();
      for (const group of tasks) {
        if (cancelled) return;
        const label = image + " " + group.join("+");
        console.log("Running " + label);
        const start = performance.now();
        const child = spawn("bash", ["server-worker.sh", image, ...group], {
          cwd,
          stdio: "inherit",
          detached: true,
        });
        children.add(child);
        try {
          const code = await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("close", resolve);
          });
          if (code !== 0) throw Error(label + " failed (" + code + ")");
          console.log(
            "Passed " +
              label +
              " in " +
              ((performance.now() - start) / 1000).toFixed(2) +
              "s",
          );
        } catch (e) {
          cancel();
          throw e;
        } finally {
          children.delete(child);
        }
      }
    }
  }
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(workers, jobs.length) }, worker),
  );
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
  const errors = results.filter((r) => r.status === "rejected");
  if (errors.length)
    throw new AggregateError(
      errors.map((r) => r.reason),
      "Database tests failed",
    );
  if (cancelled) throw Error("Database tests interrupted");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = process.argv.slice(2);
  if (names[0] === "--list") console.log(suites.join("\n"));
  else await run(names.length ? names : suites);
}
