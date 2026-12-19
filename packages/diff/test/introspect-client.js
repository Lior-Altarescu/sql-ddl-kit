import { execFileSync } from "node:child_process";

// Test-only bridge. MySQL batch mode escapes tabs, newlines and backslashes.
export function client(id, dialect, schema) {
  const pg = dialect === "postgresql";
  return async (sql) => {
    const rows = execFileSync(
      "docker",
      [
        "exec",
        "-i",
        id,
        ...(pg
          ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
          : [
              "mysql",
              "--batch",
              "--default-character-set=utf8mb4",
              "-uroot",
              "--database=" + schema,
            ]),
      ],
      {
        input: pg ? "SELECT row_to_json(r) FROM (" + sql + ") AS r;" : sql,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    )
      .trimEnd()
      .split("\n");
    if (pg) return rows.filter(Boolean).map((x) => JSON.parse(x));
    const names = rows.shift().split("\t");
    return rows.map((row) =>
      Object.fromEntries(
        row
          .split("\t")
          .map((value, i) => [
            names[i],
            value === "NULL"
              ? null
              : value.replace(
                  /\\([ntr0\\])/g,
                  (_, c) =>
                    ({ n: "\n", t: "\t", r: "\r", 0: "\0", "\\": "\\" })[c],
                ),
          ]),
      ),
    );
  };
}
