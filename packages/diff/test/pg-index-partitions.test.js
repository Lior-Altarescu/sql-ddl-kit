import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas } from "sql-ddl-kit-diff";
const pg = { dialect: "postgresql", version: "18" };
test("PostgreSQL attaches existing and new child indexes after creating their parent", () => {
  const schema =
    "CREATE TABLE p(i INT NOT NULL) PARTITION BY LIST(i); CREATE TABLE c PARTITION OF p FOR VALUES IN(1);";
  const indexes =
    "CREATE UNIQUE INDEX px ON ONLY p(i); CREATE UNIQUE INDEX cx ON c(i);";
  const attach = "ALTER INDEX px ATTACH PARTITION cx;";
  const target = schema + indexes + attach;
  assert.equal(
    diffSchemas(schema + indexes, target, pg).sql,
    'ALTER INDEX "px" ATTACH PARTITION "cx";',
  );
  assert.match(
    diffSchemas(schema, target, pg).sql,
    /ALTER INDEX "px" ATTACH PARTITION "cx";$/,
  );
  assert.equal(diffSchemas(target, schema, pg).sql, 'DROP INDEX "px";');
  const source =
    schema +
    "ALTER TABLE ONLY p ADD CONSTRAINT px PRIMARY KEY(i); CREATE UNIQUE INDEX cx ON c(i);";
  const result = diffSchemas(
    source,
    source +
      "ALTER TABLE c ADD CONSTRAINT cx PRIMARY KEY USING INDEX cx;" +
      attach,
    pg,
  );
  assert.match(result.sql, /ATTACH PARTITION "cx"/);
  assert.doesNotMatch(result.sql, /DROP NOT NULL/);
});
