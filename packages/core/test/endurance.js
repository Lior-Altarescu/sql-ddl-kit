import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { migration } from "./migrations.js";

const iterations = Number(process.env.ENDURANCE_ITERATIONS ?? 10000);
assert(
  Number.isSafeInteger(iterations) && iterations >= 1000,
  "ENDURANCE_ITERATIONS must be a safe integer of at least 1000",
);
const dialect = process.argv[2];
if (!dialect) {
  for (const name of ["mysql", "postgresql"]) {
    execFileSync(
      process.execPath,
      [
        "--expose-gc",
        "--max-old-space-size=128",
        fileURLToPath(import.meta.url),
        name,
      ],
      { stdio: "inherit" },
    );
  }
} else {
  const { parse, generate, buildSchema, validateSchema, SqlSyntaxError } =
    await import("../dist/index.js");
  const target = { dialect };
  const fixture =
    migration(target) +
    readFileSync(
      new URL(`complex/path-${dialect}.sql`, import.meta.url),
      "utf8",
    );
  const invalid = [
    "CREATE TABLE x (id int,",
    "/* unfinished",
    "CREATE TABLE x (v text DEFAULT '",
    "CREATE TABLE x (id int CHECK (" + "1+".repeat(160) + "1))",
  ];
  const padding = "/*" + "x".repeat(128 * 1024) + "*/";
  function run(i) {
    // Unique names expose unbounded caches. Large comments stress retained source slices.
    const name = "editions_" + i;
    const sql =
      (i % 50 === 0 ? padding : "") + fixture.replaceAll("editions", name);
    const model = buildSchema(generate(parse(sql, target), target), target);
    assert.equal(model.tables.length, 3);
    assert.equal(model.indexes.length, 3);
    assert.equal(model.getTable(name).columns[2].name, "edition_code");
    assert.equal(validateSchema(sql, target).valid, true);
    assert.throws(
      () => parse(sql + invalid[i % invalid.length], target),
      SqlSyntaxError,
    );
  }

  const mib = (bytes) => +(bytes / 1048576).toFixed(2);
  const samples = [];
  const started = performance.now();
  for (let i = 0; i < 500; i++) run(iterations + i);
  let completed = 0;
  for (let batch = 1; batch <= 20; batch++) {
    const stop = Math.floor((iterations * batch) / 20);
    while (completed < stop) run(completed++);
    await setImmediate();
    global.gc();
    const { heapUsed, external, rss } = process.memoryUsage();
    samples.push({
      completed,
      heapMiB: mib(heapUsed),
      externalMiB: mib(external),
      rssMiB: mib(rss),
    });
  }
  console.log(
    dialect,
    process.version,
    iterations,
    "iterations",
    Math.round(performance.now() - started),
    "ms",
  );
  console.table(samples);
  // A single V8 collection can leave transient allocations. Compare two five-sample windows.
  for (const key of ["heapMiB", "externalMiB"]) {
    const median = (rows) => rows.map((r) => r[key]).sort((a, b) => a - b)[2];
    const growth = +(
      median(samples.slice(-5)) - median(samples.slice(0, 5))
    ).toFixed(2);
    console.log(dialect, key, "median growth", growth, "MiB");
    assert(
      growth <= 8,
      `${dialect} ${key} grew by ${growth} MiB (limit 8 MiB)`,
    );
  }
  console.log(
    dialect,
    "peak RSS",
    mib(process.resourceUsage().maxRSS * 1024),
    "MiB",
  );
}
