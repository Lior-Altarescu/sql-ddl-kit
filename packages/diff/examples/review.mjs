import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { diffSchemas } from "sql-ddl-kit-diff";

// Match the library result, including risk and rollback.
export const review = diffSchemas;
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [dialect, version, source, destination] = process.argv.slice(2);
  if (!destination)
    throw Error(
      "Usage: node examples/review.mjs mysql 9.7 before.sql after.sql",
    );
  const result = review(
    readFileSync(source, "utf8"),
    readFileSync(destination, "utf8"),
    { dialect, version },
  );
  console.log(JSON.stringify(result, null, 2));
}
