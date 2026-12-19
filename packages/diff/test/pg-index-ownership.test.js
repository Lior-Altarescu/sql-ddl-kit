import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "sql-ddl-kit-diff";
test("adopting a unique index preserves continuous enforcement", () => {
  const target = { dialect: "postgresql", version: "18" };
  const table = "CREATE TABLE t(a INT, b INT);";
  const source = table + "CREATE UNIQUE INDEX idx ON t(a);";
  const result = diffSchemas(
    source,
    source + "ALTER TABLE t ADD CONSTRAINT pk PRIMARY KEY USING INDEX idx",
    target,
  );
  assert.equal(
    result.sql,
    'ALTER TABLE "t" ADD CONSTRAINT "pk" PRIMARY KEY USING INDEX "idx";',
  );
  assert.doesNotMatch(
    diffSchemas(
      source,
      table + "ALTER TABLE t ADD CONSTRAINT pk PRIMARY KEY(b)",
      target,
    ).sql,
    /USING INDEX/,
  );
});
test("PostgreSQL default foreign key timing compares equal and deferral changes are rendered", () => {
  const pg = { dialect: "postgresql", version: "18" };
  const create =
    "CREATE TABLE p(id INT PRIMARY KEY); CREATE TABLE c(id INT, CONSTRAINT fk FOREIGN KEY(id) REFERENCES p(id)";
  assert.equal(
    diffSchemas(
      create + ")",
      create + " NOT DEFERRABLE INITIALLY IMMEDIATE)",
      pg,
    ).sql,
    "",
  );
  assert.match(
    diffSchemas(create + ")", create + " DEFERRABLE INITIALLY DEFERRED)", pg)
      .sql,
    /DEFERRABLE INITIALLY DEFERRED/,
  );
});
