// Offline replay. Read private inputs from stdin and print only counts and
// line numbers so CI logs never include schemas, server names or literals.
import { createInterface } from "node:readline";
import { diffSchemas, MigrationReviewError } from "sql-ddl-kit-diff";

const versions = ["8.4", "9.7", "26.7", "26.10"];
const results = {};
let line = 0;
for await (const text of createInterface({ input: process.stdin })) {
  line++;
  if (!text.trim()) continue;
  try {
    const {
      current,
      desired,
      version,
      settings,
      options,
      expected = "empty",
    } = JSON.parse(text);
    if (
      typeof current !== "string" ||
      typeof desired !== "string" ||
      !["empty", "change", "review"].includes(expected) ||
      (version !== undefined && !versions.includes(version))
    )
      throw new Error();
    for (const v of version ? [version] : versions) {
      const counts = (results[v] ??= {
        empty: 0,
        change: 0,
        review: 0,
        error: 0,
      });
      let outcome;
      try {
        const diff = diffSchemas(
          current,
          desired,
          { ...settings, dialect: "mysql", version: v },
          options,
        );
        outcome =
          diff.identical && !diff.sql ? "empty" : diff.sql ? "change" : "error";
      } catch (e) {
        outcome = e instanceof MigrationReviewError ? "review" : "error";
      }
      counts[outcome]++;
      if (outcome !== expected) {
        console.error(
          "Line %d, MySQL %s expected %s and got %s",
          line,
          v,
          expected,
          outcome,
        );
        process.exitCode = 1;
      }
    }
  } catch {
    console.error("Invalid record at line %d", line);
    process.exitCode = 1;
  }
}
if (!Object.keys(results).length) process.exitCode = 1;
console.log(JSON.stringify(results));
