import {
  appendFileSync,
  readFileSync,
  readdirSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import { resolve, relative, sep, isAbsolute, join } from "node:path";
import { analyze, appendDDL, compare, target, validate } from "./schema.js";
import { Runner } from "./runner.js";

const levels = ["none", "low", "medium", "high", "critical", "never"];
const input = (key: string) =>
  process.env["INPUT_" + key.toUpperCase()]?.trim() ?? "";
const encode = (s: string) =>
  s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const html = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const summary = (s: string) => {
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + "\n");
};
function report(
  kind: "warning" | "error",
  file: string,
  line: number,
  text: string,
) {
  const path = encode(file).replaceAll(":", "%3A").replaceAll(",", "%2C");
  console.log(
    "::" +
      kind +
      " file=" +
      path +
      ",line=" +
      line +
      "::" +
      encode(text.slice(0, 2000)),
  );
}
function reviewFiles() {
  const root = realpathSync(process.env.GITHUB_WORKSPACE || process.cwd());
  function safe(path: string) {
    if (!path || isAbsolute(path) || /[\x00-\x1f]/.test(path))
      throw Error("Expected a workspace-relative path");
    const parts = relative(root, resolve(root, path)).split(sep);
    if (!parts[0] || parts[0] === ".." || isAbsolute(parts[0]))
      throw Error("Outside workspace");
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink())
        throw Error("Symbolic links are not allowed");
    }
    return current;
  }
  let total = 0;
  function read(path: string) {
    const file = safe(path);
    const st = lstatSync(file);
    if (!/\.sql$/i.test(file) || !st.isFile() || (total += st.size) > 128000)
      throw Error("Expected .sql files, 128000 bytes total maximum");
    const sql = readFileSync(file, "utf8")
      .replace(/^\uFEFF/, "")
      .replaceAll("\r\n", "\n");
    return { sql, file: relative(root, file).split(sep).join("/") };
  }
  const base = read(input("schema"));
  const path = input("migrations");
  const desired = input("desired");
  if (Boolean(path) === Boolean(desired))
    throw Error("Choose exactly one of migrations or desired");
  if (desired) return { base, files: [read(desired)], snapshot: true };
  const full = safe(path);
  const names = lstatSync(full).isDirectory()
    ? readdirSync(full)
        .filter((p) => /\.sql$/i.test(p))
        .sort()
        .map((p) => join(path, p))
    : [path];
  if (!names.length || names.length > 100)
    throw Error("Expected 1 to 100 pending migration files");
  return { base, files: names.map(read), snapshot: false };
}
async function main() {
  const threshold = input("fail-on") || "critical",
    replay = input("replay") || "false";
  if (
    !levels.slice(1).includes(threshold) ||
    !["true", "false"].includes(replay)
  )
    throw Error("Invalid fail-on or replay setting");
  const t = target(input("dialect") || "mysql", input("version") || undefined);
  const { base, files, snapshot } = reviewFiles();
  if (replay === "true" && (t.dialect !== "mysql" || snapshot))
    throw Error("Replay requires MySQL and pending migrations");
  function check(sql: string, file: string, offset = 0) {
    const v = validate(sql, t);
    for (const d of v.issues)
      report(
        d.severity === "error" ? "error" : "warning",
        file,
        Math.max(1, d.line - offset),
        d.code + " " + d.message,
      );
    if (v.valid !== true || !v.complete)
      throw Error("Invalid or incomplete DDL in " + file);
  }
  check(base.sql, base.file);
  const runner = new Runner();
  let current = base.sql,
    risk = "none",
    changes = 0,
    manual = false;
  const lines: string[] = [];
  try {
    if (replay === "true")
      await runner.call("create_database", {
        databaseId: "review",
        version: t.version!,
        sql: current,
      });
    for (const { file, sql } of files) {
      const next = snapshot ? sql : appendDDL(current, sql);
      check(
        next,
        file,
        snapshot
          ? 0
          : next.slice(0, next.length - sql.length).split("\n").length - 1,
      );
      try {
        const plan = snapshot
          ? compare(current, next, t)
          : analyze(current, sql, t);
        const steps =
          "steps" in plan
            ? (plan as ReturnType<typeof analyze>).steps
            : [
                {
                  line: 1,
                  kind: "Snapshot",
                  level: plan.risk.level ?? "none",
                  changes: plan.risk.changes,
                  destructive: false,
                },
              ];
        manual ||= plan.reviewRequired;
        for (const s of steps) {
          const level = s.level;
          if (levels.indexOf(level) > levels.indexOf(risk)) risk = level;
          const details = s.changes.map((c) =>
            [
              c.kind,
              c.object,
              [...(c.table ?? []), ...(c.name ?? [])].join("."),
              ...(c.reasons ?? []),
            ].join(" "),
          );
          changes += details.length;
          if (s.destructive && !details.length) {
            changes++;
            details.push(
              "Destructive statement even if the final schema is unchanged.",
            );
          }
          const message = level + " · " + s.kind + " " + details.join(" | ");
          lines.push(file + ":" + s.line + " " + message);
          if (
            (level !== "none" && level !== "low") ||
            (level === "low" && threshold === "low")
          )
            report(
              levels.indexOf(level) >= levels.indexOf(threshold)
                ? "error"
                : "warning",
              file,
              s.line,
              message,
            );
        }
        if (replay === "true")
          await runner.call("execute_sql", { databaseId: "review", sql });
        current = next;
      } catch (e) {
        report("error", file, 1, String(e));
        throw e;
      }
    }
    const net = compare(base.sql, current, t);
    if (levels.indexOf(net.risk.level ?? "none") > levels.indexOf(risk))
      risk = net.risk.level!;
    manual ||= net.reviewRequired;
    const blocked = manual || levels.indexOf(risk) >= levels.indexOf(threshold);
    const generated =
      net.sql || (net.identical ? "No net change" : "Manual review required");
    const output = { risk, changes, blocked, sql: JSON.stringify(net.sql) };
    const text =
      Object.entries(output)
        .map(([k, v]) => k + "=" + v)
        .join("\n") + "\n";
    if (Buffer.byteLength(text) > 450000)
      throw Error("Generated SQL exceeds the output limit");
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, text);
    summary(
      "## SQL DDL Kit · " +
        (blocked ? "Blocked" : "Passed") +
        "\n\nRisk **" +
        risk +
        "** · " +
        changes +
        " logical changes · MyLiteDB replay " +
        (replay === "true" ? "passed" : "off") +
        "\n\n<pre>" +
        html(lines.join("\n")).slice(0, 80000) +
        "</pre>\n\n### Net schema SQL (review only)\n<pre>" +
        html(generated) +
        "</pre>\n\nIntermediate operations can affect data even when the schema is unchanged.",
    );
    console.log("SQL DDL Kit: " + risk + ", " + changes + " changes");
    if (blocked) {
      process.exitCode = 1;
      console.log(
        "::error::" +
          (manual ? "Manual review required" : "Risk threshold reached"),
      );
    }
  } finally {
    runner.dispose();
  }
}
main().catch((error) => {
  const message = String(error).slice(0, 2000);
  console.log("::error::" + encode(message));
  summary("## SQL review failed\n<pre>" + html(message) + "</pre>");
  process.exitCode = 1;
});
