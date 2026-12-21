import { getHeapStatistics } from "node:v8";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SchemaDiff } from "../dist/index.js";
import { parse } from "sql-ddl-kit";
import { compareSchemas, previewDDL } from "../dist/analysis.js";

// Use separate processes so peak RSS belongs to one size and dialect.
const [dialect, version, size] = process.argv.slice(2);
if (!size) {
  for (const [engine, v] of [
    ["mysql", "26.10"],
    ["postgresql", "19"],
  ])
    for (const count of [10, 100, 500, 1000, 5000])
      execFileSync(
        process.execPath,
        [fileURLToPath(import.meta.url), engine, v, String(count)],
        { stdio: "inherit" },
      );
} else {
  const target = { dialect, version };
  const before = Array.from(
    { length: Number(size) },
    (_, i) =>
      "CREATE TABLE account_" +
      i +
      " (id INT PRIMARY KEY, email VARCHAR(255) NOT NULL, tenant INT);",
  ).join("\n");
  const after = before + "\nALTER TABLE account_0 ADD COLUMN active INT;";
  function measure(fn) {
    const start = performance.now();
    const result = fn();
    return [result, Math.round(performance.now() - start)];
  }
  const [nodes, parseMs] = measure(() => parse(before, target));
  assert.equal(nodes.length, Number(size));
  const [changes, diffMs] = measure(() =>
    compareSchemas(before, after, target),
  );
  assert.equal(changes.length, 1);
  const [sql, previewMs] = measure(() => previewDDL(before, after, target));
  assert.deepEqual(compareSchemas(before + "\n" + sql, after, target), []);
  const comparator = new SchemaDiff(target);
  // Cumulative allocations count temporary objects even when GC runs
  // during comparison. Older Node versions only expose peak process RSS.
  const allocated = getHeapStatistics().total_allocated_bytes;
  const [plan, standaloneMs] = measure(() => comparator.compare(before, after));
  const bytes = getHeapStatistics().total_allocated_bytes - allocated;
  assert.equal(plan.sql, sql);
  console.log(
    JSON.stringify({
      dialect,
      version,
      tables: +size,
      parseMs,
      diffMs,
      previewMs,
      standaloneMs,
      ...(Number.isFinite(bytes) && {
        standaloneAllocatedMiB: Math.round(bytes / 1024 ** 2),
      }),
      peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    }),
  );
}
