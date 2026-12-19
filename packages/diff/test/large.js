import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "../../core/test/large-fixture.js";
import { compareSchemas, previewDDL } from "../dist/analysis.js";
const [container, engine, version] = process.argv.slice(2);
// Keep peak RSS specific to each dialect. Both child processes share the
// checksum-verified archive, and measurements exclude fixture extraction.
if (!container && !engine) {
  const root = mkdtempSync(join(tmpdir(), "diff-benchmark-"));
  try {
    const file = process.env.ZABBIX_DEB || join(root, "scripts.deb");
    fixture("postgresql", root);
    for (const [dialect, v] of [
      ["postgresql", "19"],
      ["mysql", "26.10"],
    ]) {
      execFileSync(
        process.execPath,
        [fileURLToPath(import.meta.url), "", dialect, v],
        { stdio: "inherit", env: { ...process.env, ZABBIX_DEB: file } },
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), "diff-zabbix-"));
try {
  const dialect = engine;
  const target = { dialect, version },
    pg = dialect === "postgresql";
  const sql = fixture(dialect, dir);
  const migration =
    "ALTER TABLE users ADD COLUMN ddlkit_review INT;CREATE INDEX ddlkit_ix ON users(ddlkit_review);";
  const desired = sql + "\n" + migration;
  const timings = [];
  let generated;
  for (let i = 0; i < (container ? 1 : 5); i++) {
    const start = performance.now();
    const ddl = previewDDL(sql, desired, target);
    timings.push(Math.round(performance.now() - start));
    generated ??= ddl;
    assert.equal(ddl, generated);
  }
  assert.deepEqual(compareSchemas(sql + "\n" + generated, desired, target), []);
  assert.equal(compareSchemas(sql, desired, target).length, 2);
  console.log(
    dialect,
    version,
    sql.length,
    "DDL characters, preview ms",
    timings,
    "median ms",
    timings.toSorted((a, b) => a - b)[Math.floor(timings.length / 2)],
    "process peak RSS MiB",
    Math.round(process.resourceUsage().maxRSS / 1024),
  );
  if (container) {
    function inspect(name, patch) {
      const setup = pg
        ? "CREATE SCHEMA " + name + ";SET search_path=" + name + ";"
        : "CREATE DATABASE " + name + ";USE " + name + ";";
      const checks = `
 SELECT 'T',table_name FROM information_schema.tables WHERE table_schema='${name}';
 SELECT 'C',table_name,column_name,ordinal_position,${pg ? "data_type" : "column_type"},is_nullable,column_default FROM information_schema.columns WHERE table_schema='${name}';
 SELECT 'K',table_name,constraint_name,column_name,ordinal_position FROM information_schema.key_column_usage WHERE table_schema='${name}';
 SELECT 'F',constraint_name,unique_constraint_name,update_rule,delete_rule FROM information_schema.referential_constraints WHERE constraint_schema='${name}';
 ${pg ? `SELECT 'I',tablename,indexname,replace(indexdef,'${name}.','') FROM pg_indexes WHERE schemaname='${name}';` : `SELECT 'I',table_name,index_name,seq_in_index,column_name,non_unique FROM information_schema.statistics WHERE table_schema='${name}';`}`;
      return execFileSync(
        "docker",
        [
          "exec",
          "-i",
          container,
          ...(pg
            ? [
                "psql",
                "-XqAt",
                "-F",
                "\t",
                "-U",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
              ]
            : ["mysql", "-NBr", "-uroot"]),
        ],
        {
          input: [setup, sql, patch, checks].join("\n"),
          encoding: "utf8",
          maxBuffer: 32e6,
        },
      )
        .trimEnd()
        .split("\n")
        .sort();
    }
    const actual = inspect("diff_actual", generated),
      expected = inspect("diff_desired", migration);
    assert.equal(actual.filter((s) => s.startsWith("T\t")).length, 203);
    assert.equal(actual.filter((s) => s.startsWith("C\t")).length, 1571);
    assert.ok(actual.some((s) => s.startsWith("I\tusers\tddlkit_ix\t")));
    assert.deepEqual(actual, expected);
    console.log(
      dialect,
      version,
      "Zabbix 7.0.9 migrated catalog matches",
      actual.length,
      "catalog rows",
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
