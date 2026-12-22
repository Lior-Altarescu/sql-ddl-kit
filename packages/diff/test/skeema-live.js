// Run only via DIFF_SUITES=skeema-live bash test/live.sh mysql:8.4.
// Measures a prepared workspace and a warm Node process, excluding Docker
// transport, fixture creation, and verification from both measurements.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { diffSchemas, MigrationReviewError } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
assert.equal(dialect, "mysql");
assert.ok(
  process.env.SKEEMA_BIN,
  "Set SKEEMA_BIN to a Linux Skeema executable",
);
const target = { dialect, version };
const options = {
  structuredStatements: true,
  combineCompatibleAlters: true,
  mysqlAlterIndexes: true,
};
const rounds = Number(process.env.ROUNDS ?? 5);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
const cases = [
  ["unchanged", "id INT PRIMARY KEY", "id INT PRIMARY KEY"],
  [
    "compressed add",
    "id INT PRIMARY KEY",
    "id INT PRIMARY KEY, n INT NOT NULL",
    "ROW_FORMAT=COMPRESSED",
  ],
  ["plain adds", "id INT PRIMARY KEY", "id INT PRIMARY KEY, n INT, m INT"],
  ["VARCHAR shrink", "v VARCHAR(100)", "v VARCHAR(50)"],
  ["unique index", "v INT", "v INT, UNIQUE KEY uq(v)"],
  ["nullable to required", "v INT", "v INT NOT NULL"],
  [
    "key prefix",
    "v VARCHAR(30),PRIMARY KEY(v)",
    "v VARCHAR(30),PRIMARY KEY(v(10))",
  ],
  ["visible index", "i INT,KEY ix(i) INVISIBLE", "i INT,KEY ix(i)"],
  ["generated", "i INT,g INT AS (i+1) STORED", "i INT,g INT AS (i+2) STORED"],
  [
    "retention",
    "i INT,k INT,PRIMARY KEY(i,k)",
    "i INT,PRIMARY KEY(i)",
    "PARTITION BY HASH(k) PARTITIONS 2",
    "",
  ],
  [
    "charset downgrade",
    "v VARCHAR(20)",
    "v VARCHAR(20)",
    "CHARSET=utf8mb4",
    "CHARSET=utf8mb3",
  ],
];
const docker = (args, input) =>
  execFileSync("docker", args, { input, encoding: "utf8" });
const shell = (cmd, input) =>
  docker(["exec", "-i", id, "sh", "-ec", cmd], input);
docker(["cp", process.env.SKEEMA_BIN, id + ":/tmp/skeema"]);
const dir = shell("mktemp -d").trim();
assert.match(dir, /^\/tmp\/tmp\.[a-zA-Z0-9]+$/);
const run = (cmd, input) => shell("cd " + dir + "\n" + cmd, input);
run(
  "cat > .skeema",
  "schema=shadow_test\n[production]\nhost=127.0.0.1\nuser=root\n",
);
const db = connectSession(id, false, "ddl_test");
const median = (values) =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
function skeema() {
  const result = run(`
start=$(date +%s%N)
code=0
/tmp/skeema diff --skip-lint --partitioning=modify >plan 2>log || code=$?
if [ "$code" = 2 ] && grep -q 'unsafe statement' log; then
  retry=0
  /tmp/skeema diff --skip-lint --partitioning=modify --allow-unsafe >plan 2>log || retry=$?
  if [ "$retry" != 1 ]; then cat log >&2; exit 1; fi
elif [ "$code" -gt 1 ]; then cat log >&2; exit 1; fi
echo "$code $(( $(date +%s%N) - start ))"
cat plan`);
  const [line, ...sql] = result.split("\n");
  const [code, ns] = line.split(" ").map(Number);
  return {
    code,
    ms: ns / 1e6,
    alters: sql.filter((s) => s.startsWith("ALTER TABLE")).length,
  };
}
function plan(source, desired) {
  try {
    return diffSchemas(source, desired, target, options);
  } catch (e) {
    if (!(e instanceof MigrationReviewError && e.reviewAvailable)) throw e;
    return diffSchemas(source, desired, target, {
      ...options,
      reviewOnly: true,
    });
  }
}
const rows = [];
try {
  await db.execute("CREATE DATABASE shadow_test");
  await db.execute("USE shadow_test");
  const server = (await db.query("SELECT VERSION() AS v"))[0].v;
  const cli = run("/tmp/skeema --version").trim();
  for (const [name, a, b, left = "", right = left] of cases) {
    const table = (cols, tail) =>
      "CREATE TABLE audit(" + cols + ") ENGINE=InnoDB " + tail + ";";
    await db.execute(table(a, left));
    const show = async () =>
      (await db.query("SHOW CREATE TABLE audit"))[0]["Create Table"] + ";";
    const source = await show();
    await db.execute(
      table(b, right).replace(
        "CREATE TABLE audit",
        "CREATE TABLE ddl_test.shadow_desired",
      ),
    );
    const desired =
      (await db.query("SHOW CREATE TABLE ddl_test.shadow_desired"))[0][
        "Create Table"
      ].replace("`shadow_desired`", "`audit`") + ";";
    await db.execute("DROP TABLE ddl_test.shadow_desired");
    run("cat > audit.sql", desired);
    const result = plan(source, desired),
      baseline = skeema();
    if (["plain adds", "retention"].includes(name))
      assert.equal(result.statements.length, 1, name);
    if (name === "charset downgrade") assert.equal(result.reviewOnly, true);
    assert.equal(result.identical, baseline.code === 0, name);
    const kitMs = [],
      skeemaMs = [];
    for (let i = 0; i < rounds; i++) {
      const start = performance.now();
      const next = plan(source, desired);
      kitMs.push(performance.now() - start);
      assert.deepEqual(next, result);
      const shadow = skeema();
      assert.equal(shadow.code, baseline.code);
      skeemaMs.push(shadow.ms);
    }
    const review =
      result.reviewOnly === true || result.statements.some((s) => s.reviewOnly);
    // Only disposable empty tables. Never send a review artifact to MySQL.
    if (!review) {
      for (const s of result.statements) await db.execute(s.sql);
      assert.equal(plan(await show(), desired).identical, true, name);
      assert.equal(skeema().code, 0, name);
    }
    rows.push({
      name,
      skeemaUnsafe: baseline.code === 2,
      dataLoss: result.risk.dataLoss,
      requiresManualReview: result.risk.requiresManualReview,
      reviewOnly: review,
      skeemaAlters: baseline.alters,
      kitAlters: result.statements.filter((s) => s.command === "ALTER").length,
      skeemaMedianMs: median(skeemaMs),
      kitMedianMs: median(kitMs),
    });
    await db.execute("DROP TABLE audit");
  }
  console.log(JSON.stringify({ server, cli, rounds, rows }, null, 2));
} finally {
  await db.close();
}
