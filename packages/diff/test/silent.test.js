import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";
for (const dialect of ["mysql", "postgresql"]) {
  test(dialect + " exposes rename ambiguity without guessing intent", () => {
    const source =
      "CREATE TABLE contacts(id INT PRIMARY KEY, email VARCHAR(255), age BIGINT);";
    const desired = source
      .replace("email", "contact_email")
      .replace(", age BIGINT", "");
    const drop = diffSchemas(source, desired, { dialect });
    assert.equal(drop.risk.level, "critical");
    assert.equal(drop.rollbackSQL, null);
    const reasons = (plan, name) =>
      plan.risk.changes
        .find((c) => c.kind === "drop" && c.name[0] === name)
        .reasons.join(" ");
    assert.match(reasons(drop, "email"), /Possible rename to "contact_email"/);
    assert.doesNotMatch(reasons(drop, "age"), /contact_email/);
    const ambiguous = diffSchemas(
      source,
      desired.replace("contact_email", "backup VARCHAR(255), contact_email"),
      { dialect },
    );
    assert.match(reasons(ambiguous, "email"), /Multiple possible rename/);
    assert.doesNotMatch(ambiguous.sql, /RENAME/);
    const table = diffSchemas(source, source.replace("contacts", "addresses"), {
      dialect,
    });
    assert.match(
      table.risk.changes.find((c) => c.kind === "drop").reasons.join(" "),
      /Possible rename to .*addresses/,
    );
  });
}
test("MySQL requires strict mode to avoid replacing NULL values", () => {
  const config = { dialect: "mysql", version: "8.4" };
  const src = "CREATE TABLE t(id INT PRIMARY KEY,n INT) ENGINE=InnoDB;";
  const risk = (target, type = "INT") =>
    diffSchemas(src, src.replace("n INT", "n " + type + " NOT NULL"), target)
      .risk.changes[0];
  assert.equal(risk(config).level, "critical");
  assert.equal(risk(config).algorithm, null);
  assert.equal(risk(config, "BIGINT").algorithm, "COPY");
  assert.equal(
    risk({ ...config, sqlMode: "STRICT_TRANS_TABLES" }).algorithm,
    "INPLACE",
  );
  const nonstrict = risk({ ...config, sqlMode: "" });
  assert.equal(nonstrict.algorithm, "COPY");
  assert.equal(nonstrict.table_locks, "writes_blocked");
  assert.match(nonstrict.reasons.join(" "), /replace existing NULLs/);
});
