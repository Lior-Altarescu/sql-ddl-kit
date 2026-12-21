import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";
const pg = { dialect: "postgresql", version: "19" };
const ddl = (type) => 'CREATE TABLE t("odd""column" ' + type + ");";
test("PostgreSQL text input casts preserve default ordering, quoted names and risk", () => {
  for (const [type, level] of [
    ["numeric(8,2)", "critical"],
    ["uuid", "high"],
    ["jsonb", "critical"],
    ["timestamp with time zone", "critical"],
    ["boolean", "high"],
  ]) {
    const plan = diffSchemas(ddl("text DEFAULT 'old'"), ddl(type), pg);
    assert.match(plan.sql, /DROP DEFAULT;\n.*USING CAST\("odd""column" AS /);
    assert.equal(plan.risk.level, level);
    assert.equal(plan.risk.changes[0].table_rewrite, true);
    assert.equal(plan.rollbackSQL, null);
  }
});
test("PostgreSQL narrowing text must preserve assignment length checks", () => {
  for (const type of ["varchar(5)", "char(3)"]) {
    assert.doesNotMatch(
      diffSchemas(ddl("text"), ddl(type), pg).sql,
      /USING CAST/,
    );
  }
});
test("PostgreSQL strips fixed CHAR padding before UUID input", () => {
  assert.match(
    diffSchemas(ddl("CHAR(100)"), ddl("uuid"), pg).sql,
    /USING CAST\(CAST\("odd""column" AS TEXT\) AS uuid\)/i,
  );
});
