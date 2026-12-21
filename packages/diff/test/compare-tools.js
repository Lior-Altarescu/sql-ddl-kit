// Opt-in, local only. See compare-tools.md for the pinned external tools.
// Compare effects rather than SQL strings or arbitrary statement order.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { expressionTargets } from "../../core/test/expression-targets.js";
import { diffSchemas } from "../dist/index.js";

const docker = (args, input) =>
  execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: "pipe",
    timeout: 60000,
  }).trim();
const fixtures = [
  ["add_field", "v INT", "v INT, flag INT NOT NULL DEFAULT 2"],
  ["grow_field", "v VARCHAR(10)", "v VARCHAR(80)"],
  ["narrow_field", "v VARCHAR(80)", "v VARCHAR(10)"],
  ["require_field", "v INT", "v INT NOT NULL"],
  ["permit_null", "v INT NOT NULL", "v INT"],
  ["set_default", "v INT", "v INT DEFAULT 5"],
  ["clear_default", "v INT DEFAULT 5", "v INT"],
  ["change_default", "v INT DEFAULT 5", "v INT DEFAULT 20"],
  ["widen_number", "v INT", "v BIGINT"],
  [
    "secondary_key",
    "v INT",
    "v INT",
    "CREATE INDEX ix_v ON secondary_key(v,id);",
  ],
  ["unique_key", "v INT", "v INT, CONSTRAINT uq_v UNIQUE(v)"],
  ["drop_field", "v INT, extra INT", "v INT"],
];
const schema = (side, pg) =>
  fixtures
    .map(
      ([name, source, desired, index]) =>
        "CREATE TABLE " +
        name +
        " (id INT PRIMARY KEY, " +
        (side ? desired : source) +
        ")" +
        (pg ? "" : " ENGINE=InnoDB") +
        ";" +
        (side && index ? "\n" + index : ""),
    )
    .join("\n");
const rows = fixtures
  .map(([name]) => "INSERT INTO " + name + "(id,v) VALUES (1,'3'),(2,'4');")
  .join("\n");

async function check(config) {
  const { dialect, version } = config;
  const pg = dialect === "postgresql";
  const image = (pg ? "postgres" : "mysql") + ":" + version;
  const root = mkdtempSync("/tmp/ddl-compare-");
  const dir = root + "/ddl",
    socket = root + "/socket";
  mkdirSync(dir);
  mkdirSync(socket);
  const mount = socket + ":/var/run/" + (pg ? "postgresql" : "mysqld");
  let id;
  try {
    id = docker([
      "run",
      "--rm",
      "--network",
      "none",
      "-d",
      "-v",
      mount,
      ...(pg
        ? ["-e", "POSTGRES_HOST_AUTH_METHOD=trust"]
        : [
            "--tmpfs",
            "/var/lib/mysql:rw,size=1g",
            "-e",
            "MYSQL_ALLOW_EMPTY_PASSWORD=yes",
          ]),
      image,
    ]);
    const query = (db, sql) =>
      docker(
        [
          "exec",
          "-i",
          id,
          ...(pg
            ? [
                "psql",
                "-XqAt",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "postgres",
                "-d",
                db,
              ]
            : ["mysql", "-NBr", "-uroot", db]),
        ],
        sql,
      );
    const admin = pg ? "postgres" : "mysql";
    for (let i = 0; i < 90; i++) {
      try {
        if (
          docker(["exec", id, "cat", "/proc/1/comm"]) ===
            (pg ? "postgres" : "mysqld") &&
          query(admin, "select 1;") === "1"
        )
          break;
      } catch {}
      await wait(1000);
    }
    const initial = schema(false, pg),
      target = schema(true, pg);
    for (const db of ["kit_peer", "kit_local", "kit_goal"]) {
      query(admin, "CREATE DATABASE " + db + ";");
      query(db, (db === "kit_goal" ? target : initial) + "\n" + rows);
    }
    const url = (db) => "postgresql://postgres@/" + db + "?host=" + socket;
    if (!pg) {
      writeFileSync(
        dir + "/.skeema",
        "host=localhost\nuser=root\nschema=kit_peer\nsocket=" +
          socket +
          "/mysqld.sock\n",
      );
      // Skeema consumes table definitions. Give it the same index inline
      // because its filesystem reader skips standalone CREATE INDEX.
      const skeemaTarget = target.replace(
        "v INT) ENGINE=InnoDB;\nCREATE INDEX ix_v ON secondary_key(v,id);",
        "v INT, KEY ix_v(v,id)) ENGINE=InnoDB;",
      );
      assert.notEqual(skeemaTarget, target);
      writeFileSync(dir + "/all.sql", skeemaTarget);
    }
    const tool = pg ? "migra" : "skeema";
    const result = spawnSync(
      tool,
      pg
        ? ["--unsafe", url("kit_peer"), url("kit_goal")]
        : ["diff", "--allow-unsafe"],
      {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: root },
        encoding: "utf8",
        timeout: 60000,
      },
    );
    if (result.error) throw result.error;
    if (![0, 1, 2].includes(result.status) || !result.stdout.trim())
      throw Error(tool + ": " + result.status + " " + result.stderr);
    const plan = diffSchemas(initial, target, config);
    console.log(
      JSON.stringify({
        image,
        tool,
        peerSQL: result.stdout,
        localSQL: plan.sql,
      }),
    );
    assert.equal(plan.risk.level, "critical");
    const inspect = (db) =>
      query(
        db,
        (pg
          ? `
 SELECT c.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid)
 FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum;
 SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY tablename,indexname;
 `
          : fixtures
              .map(([name]) => "SHOW CREATE TABLE " + name + ";")
              .join("\n")) +
          "\n" +
          fixtures
            .map(([name]) => "SELECT * FROM " + name + " ORDER BY id;")
            .join("\n"),
      );
    const expected = inspect("kit_goal");
    for (const [db, sql] of [
      ["kit_local", plan.sql],
      ["kit_peer", result.stdout],
    ]) {
      assert.notEqual(inspect(db), expected);
      query(db, sql);
      assert.deepEqual(inspect(db), expected, db + " " + image);
      query(db, "INSERT INTO clear_default(id) VALUES(3);");
      assert.equal(
        query(
          db,
          "SELECT COUNT(*) FROM clear_default WHERE id=3 AND v IS NULL;",
        ),
        "1",
      );
    }
    console.log(
      image,
      tool,
      fixtures.length,
      "table changes matched reference catalogs, defaults and rows",
    );
  } finally {
    if (id) {
      try {
        docker([
          "exec",
          "-u",
          "0",
          id,
          "chown",
          process.getuid() + ":" + process.getgid(),
          mount.split(":")[1],
        ]);
      } finally {
        docker(["rm", "-f", id]);
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}
const targets = expressionTargets.filter(
  (t) => !process.argv[2] || t.dialect === process.argv[2],
);
assert.ok(targets.length);
for (const config of targets) await check(config);
