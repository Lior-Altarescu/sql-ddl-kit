import { diffSchemas } from "sql-ddl-kit-diff";
import { pathToFileURL } from "node:url";

// Existing installations already store book_id and index the SHA-256 of the lowercase format.
// PostgreSQL uses pgcrypto's immutable digest(text, text) function.
export function editions(target) {
  const mysql = target.dialect === "mysql";
  const before = mysql
    ? `CREATE TABLE editions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  book_id INT NOT NULL,
  attributes JSON NOT NULL,
  edition_code CHAR(64) GENERATED ALWAYS AS (
    SHA2(LOWER(attributes ->> '$.format'), 256)
  ) VIRTUAL,
  INDEX idx_edition_code (edition_code)
) ENGINE=InnoDB;`
    : `CREATE TABLE editions (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  book_id INT NOT NULL,
  attributes JSONB NOT NULL,
  edition_code TEXT GENERATED ALWAYS AS (
    encode(digest(lower(attributes ->> 'format'), 'sha256'), 'hex')
  ) STORED
);
CREATE INDEX idx_edition_code ON editions(edition_code);`;
  const after =
    before +
    "\nCREATE INDEX idx_book_edition ON editions(book_id, edition_code);";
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
    const { plan } = editions(target);
    console.log(target.dialect, plan.risk);
    console.log(plan.sql);
    console.log("Rollback after successful deployment");
    console.log(plan.rollbackSQL);
  }
}
