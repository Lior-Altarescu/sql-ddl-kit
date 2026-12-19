import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
// One CLI process per session. Merge stderr before Docker multiplexing so
// errors are delivered before the corresponding end-of-statement marker.
// Keep the process alive after an error to exercise explicit cleanup.
export function connectSession(
  id,
  pg,
  schema,
  connectionArgs = [],
  deadlineMs = 20000,
  user = pg ? "postgres" : "root",
) {
  const proc = spawn("docker", [
    "exec",
    "-i",
    id,
    "sh",
    "-c",
    'exec "$@" 2>&1',
    "sh",
    ...(pg
      ? ["psql", ...connectionArgs, "-XqAt", "-U", user]
      : [
          "mysql",
          ...connectionArgs,
          "--batch",
          ...(connectionArgs.length ? [] : ["--force"]),
          "--unbuffered",
          "--skip-reconnect",
          "--default-character-set=utf8mb4",
          "-u" + user,
          schema,
        ]),
  ]);
  const closed = once(proc, "close");
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const send = async (sql) => {
    const timer = setTimeout(() => proc.kill(), deadlineMs);
    try {
      proc.stdin.write(
        sql.trim().replace(/;$/, "") +
          (pg
            ? ";\n\\echo __guard_end__\n"
            : ";\nSELECT '__guard_end__' AS __marker__;\n"),
      );
      const result = [];
      for (;;) {
        const { done, value } = await lines.next();
        if (done) throw new Error("Guard CLI closed: " + result.join("\n"));
        if (value === "__guard_end__") break;
        if (value !== "__marker__") result.push(value);
      }
      if (result.some((s) => /^ERROR/.test(s)))
        throw new Error(result.join("\n"));
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async execute(sql) {
      await send(sql);
    },
    async query(sql) {
      if (pg)
        return (
          await send(
            "SELECT row_to_json(r) FROM (" + sql.replace(/;\s*$/, "") + ") r",
          )
        ).map((s) => JSON.parse(s));
      const [header, ...rows] = await send(sql);
      // MySQL batch mode omits even the header for an empty result.
      if (header === undefined) return [];
      const names = header.split("\t");
      return rows.map((line) =>
        Object.fromEntries(
          line
            .split("\t")
            .map((v, i) => [
              names[i],
              v === "NULL"
                ? null
                : v.replace(
                    /\\([ntr0\\])/g,
                    (_, c) =>
                      ({ n: "\n", t: "\t", r: "\r", 0: "\0", "\\": "\\" })[c],
                  ),
            ]),
        ),
      );
    },
    async close() {
      proc.stdin.end();
      const [code] = await closed;
      assert.equal(code, 0);
    },
  };
}
