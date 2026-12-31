import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const schema = "CREATE TABLE books (id INT PRIMARY KEY, stock INT);";
function run(t, files, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ddl-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "pending"));
  for (const [name, sql] of Object.entries({ "current.sql": schema, ...files }))
    writeFileSync(join(dir, name), sql);
  const summary = join(dir, "summary"),
    output = join(dir, "output");
  const result = spawnSync(process.execPath, ["dist/action.js"], {
    encoding: "utf8",
    timeout: 20000,
    env: {
      ...process.env,
      GITHUB_WORKSPACE: dir,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      INPUT_SCHEMA: "current.sql",
      INPUT_MIGRATIONS: "pending",
      ...options,
    },
  });
  return {
    ...result,
    summary: readFileSync(summary, "utf8"),
    output: existsSync(output) ? readFileSync(output, "utf8") : "",
  };
}
test("ordered MySQL replay and net SQL", (t) => {
  const r = run(
    t,
    {
      "pending/02.sql": "CREATE INDEX by_price ON books(price);",
      "pending/01.sql": "ALTER TABLE books ADD price INT;",
    },
    { INPUT_REPLAY: "true" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.output, /blocked=false/);
  assert.match(r.output, /sql=.*price/);
  assert.match(r.summary, /replay passed/);
});
test("destructive changes are reported even if reversed", (t) => {
  const file = {
    "pending/01.sql":
      "-- comment\nALTER TABLE books DROP stock;\nALTER TABLE books ADD stock INT;",
  };
  const r = run(t, file);
  assert.equal(r.status, 1);
  assert.match(r.output, /risk=critical/);
  assert.match(r.stdout, /::error file=pending\/01.sql,line=2::/);
  assert.match(r.summary, /No net change/);
  assert.equal(run(t, file, { "INPUT_FAIL-ON": "never" }).status, 0);
});
test("snapshot comparison with PostgreSQL, fail closed on invalid configuration", (t) => {
  const opts = {
    INPUT_DIALECT: "postgresql",
    INPUT_DESIRED: "next.sql",
    INPUT_MIGRATIONS: "",
  };
  const files = { "next.sql": schema };
  assert.equal(run(t, files, opts).status, 0);
  for (const o of [
    { INPUT_REPLAY: "true" },
    { INPUT_VERSION: "8.4" },
    { INPUT_DESIRED: "../other.sql" },
    { INPUT_MIGRATIONS: "pending" },
    { "INPUT_FAIL-ON": "typo" },
  ])
    assert.equal(run(t, files, { ...opts, ...o }).status, 1);
});
test("invalid SQL produces a file annotation, no raw workflow commands", (t) => {
  const r = run(t, {
    "pending/03.sql":
      "ALTER TABLE books ADD x INT;\nALTER TABLE books DROP missing;",
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /file=pending\/03.sql,line=2/);
  assert.equal(run(t, {}).status, 1);
});
