import { createHash } from "node:crypto";
import { checkPerformance } from "./performance.js";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { parse, generate, buildSchema, validateSchema } from "../dist/index.js";
const [mode, dialect] = process.argv.slice(2);
const check = process.argv.includes("--check");
if (check)
  assert.equal(
    typeof process.threadCpuUsage,
    "function",
    "The performance gate needs process.threadCpuUsage. Use Node 26.",
  );
const count = check ? 1000 : Number(process.env.BENCH_TABLES ?? 1000),
  rounds = check ? 5 : Number(process.env.BENCH_ROUNDS ?? 5);
for (const n of [count, rounds]) assert(Number.isSafeInteger(n) && n > 0);
function synthetic(db) {
  return Array.from(
    { length: count },
    (
      _,
      i,
    ) => `CREATE TABLE item_${i}(id BIGINT PRIMARY KEY,parent_id BIGINT,amount decimal(12,2) NOT NULL,qty integer NOT NULL,total decimal(15,2) GENERATED ALWAYS AS (qty*amount) STORED, metadata ${db === "mysql" ? "json" : "jsonb"} NOT NULL${i ? ",CONSTRAINT fk_" + i + " FOREIGN KEY(parent_id) REFERENCES item_" + (i - 1) + "(id)" : ""});
CREATE INDEX parent_${i} ON item_${i}(parent_id);
CREATE INDEX amount_${i} ON item_${i}(total);`,
  ).join("\n");
}
function median(times) {
  times.sort((a, b) => a - b);
  return (
    (times[Math.floor((rounds - 1) / 2)] + times[Math.floor(rounds / 2)]) / 2
  );
}
function cpuMs(start) {
  const { user, system } = process.threadCpuUsage(start);
  return (user + system) / 1000;
}
function referenceTime() {
  const input = JSON.stringify(
    Array(40000).fill({
      kind: "Column",
      name: "amount",
      type: "decimal",
      nullable: false,
    }),
  );
  JSON.parse(input);
  return median(
    Array.from({ length: rounds }, () => {
      global.gc();
      const start = process.threadCpuUsage();
      const rows = JSON.parse(input);
      const elapsed = cpuMs(start);
      assert.equal(rows.length, 40000);
      return elapsed;
    }),
  );
}
if (mode !== "--worker") {
  const cache = mkdtempSync(tmpdir() + "/ddl-bench-");
  try {
    for (const db of ["mysql", "postgresql"]) {
      const input =
        mode === "--real"
          ? (await import("./large-fixture.js")).fixture(db, cache)
          : synthetic(db);
      const run = () =>
        execFileSync(
          process.execPath,
          [
            "--expose-gc",
            fileURLToPath(import.meta.url),
            "--worker",
            db,
            ...(check ? ["--check"] : []),
          ],
          {
            input,
            stdio: ["pipe", check ? "pipe" : "inherit", "inherit"],
            encoding: "utf8",
          },
        );
      if (check)
        checkPerformance(db, () => {
          const sample = JSON.parse(run());
          console.log(
            db,
            process.version,
            "median CPU ms and peak MiB",
            sample,
          );
          return sample;
        });
      else run();
    }
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
} else {
  const sql = readFileSync(0, "utf8"),
    target = { dialect },
    ast = parse(sql, target);
  globalThis.benchmarkInput = ast; // Keep the generator input alive across every heap measurement.
  const stages = {
    parse: () => parse(sql, target),
    generate: () => generate(ast, target),
    buildSchema: () => buildSchema(sql, target),
    validateSchema: () => validateSchema(sql, target),
  };
  const mb = (n) => +(n / 1048576).toFixed(2);
  const sample = check
    ? {
        sha256: createHash("sha256").update(sql).digest("hex"),
        reference: +referenceTime().toFixed(2),
      }
    : null;
  if (!check)
    console.log(
      process.version,
      dialect,
      Buffer.byteLength(sql),
      "bytes",
      ast.length,
      "statements",
      rounds,
      "rounds",
    );
  const rows = [];
  for (const [stage, run] of Object.entries(stages)) {
    let value = run();
    if (stage === "validateSchema")
      assert(value.valid, JSON.stringify(value.diagnostics.slice(0, 3)));
    value = null;
    const heap = () => {
      global.gc();
      return process.memoryUsage().heapUsed;
    };
    const before = heap(),
      times = [];
    for (let i = 0; i < rounds; i++) {
      global.gc();
      const start = check ? process.threadCpuUsage() : performance.now();
      value = run();
      times.push(check ? cpuMs(start) : performance.now() - start);
      if (i < rounds - 1) value = null;
    }
    const live = heap();
    assert(value);
    value = null;
    const after = heap();
    const elapsed = median(times);
    if (check) {
      sample[stage] = +elapsed.toFixed(2);
      continue;
    }
    rows.push({
      stage,
      medianMs: +elapsed.toFixed(2),
      maxMs: +times.at(-1).toFixed(2),
      statementsPerSec: Math.round((1000 * ast.length) / elapsed),
      liveDeltaMiB: mb(live - before),
      releasedDeltaMiB: mb(after - before),
      processPeakMiB: mb(process.resourceUsage().maxRSS * 1024),
    });
  }
  if (check) {
    sample.peakMiB = mb(process.resourceUsage().maxRSS * 1024);
    console.log(JSON.stringify(sample));
  } else console.table(rows);
}
