import { diffSchemas } from "sql-ddl-kit-diff";
import { pathToFileURL } from "node:url";

// Existing installations already store tenant_id and index the SHA-256 of the path.
// PostgreSQL uses pgcrypto's immutable digest(text, text) function.
export function documents(target) {
  const mysql = target.dialect === "mysql";
  const before = mysql
    ? `CREATE TABLE documents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id INT NOT NULL,
  metadata JSON NOT NULL,
  path_sha CHAR(64) GENERATED ALWAYS AS (
    SHA2(LOWER(metadata ->> '$.path'), 256)
  ) VIRTUAL,
  INDEX idx_path_sha (path_sha)
) ENGINE=InnoDB;`
    : `CREATE TABLE documents (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id INT NOT NULL,
  metadata JSONB NOT NULL,
  path_sha TEXT GENERATED ALWAYS AS (
    encode(digest(lower(metadata ->> 'path'), 'sha256'), 'hex')
  ) STORED
);
CREATE INDEX idx_path_sha ON documents(path_sha);`;
  const after =
    before +
    "\nCREATE INDEX idx_tenant_path ON documents(tenant_id, path_sha);";
  return {
    before,
    after,
    plan: diffSchemas(before, after, target),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  for (const target of [
    { dialect: "mysql", version: "26.10" },
    { dialect: "postgresql", version: "19" },
  ]) {
    const { plan } = documents(target);
    console.log(target.dialect, plan.risk);
    console.log(plan.sql);
    console.log("Rollback after successful deployment");
    console.log(plan.rollbackSQL);
  }
}
