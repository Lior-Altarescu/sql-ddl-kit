import { tsc } from "../../../scripts/tsc.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as api from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" };
const pg = { dialect: "postgresql", version: "19" };

test("package root exposes the documented named exports", () => {
  assert.deepEqual(Object.keys(api).sort(), [
    "DDLKit",
    "SqlSyntaxError",
    "buildSchema",
    "checkDomainValue",
    "discoverPostgresCatalog",
    "generate",
    "getCollations",
    "getExtensionTypes",
    "getFunctions",
    "inferExpression",
    "parse",
    "parseExpression",
    "parseJsonPath",
    "postgresCatalogSQL",
    "postgresTarget",
    "resolveJsonPath",
    "tokenize",
    "validateSchema",
  ]);
});

test("published declarations typecheck for a strict TypeScript consumer", () => {
  execFileSync(
    process.execPath,
    [
      tsc,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--verbatimModuleSyntax",
      fileURLToPath(new URL("./api-types.ts", import.meta.url)),
    ],
    { stdio: "inherit" },
  );
});

test("generated JSON hash and index survive the public parse/generate/schema pipeline", () => {
  const sql = `CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    attributes JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
      SHA2(LOWER(attributes ->> '$.format'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
  );`;
  const ddl = api.generate(api.parse(sql, mysql), mysql);
  const schema = api.buildSchema(ddl, mysql);
  assert.equal(schema.getTable("editions").columns[2].name, "edition_code");
  const graph = schema.dependencyGraph;
  const source = graph.column("editions", "attributes");
  assert.deepEqual(
    graph.dependentsOf(source.id).map((n) => n.name),
    ["$.format", "LOWER", "SHA2", "edition_code", "idx_edition_code"],
  );
  const validation = api.validateSchema(ddl, mysql);
  assert.equal(validation.valid, true);
  assert.equal(validation.complete, true);
});

test("syntax failures carry positions and semantic outcomes distinguish uncertainty", () => {
  assert.throws(
    () => api.parse("create table t (", pg),
    (error) => {
      assert.ok(error instanceof api.SqlSyntaxError);
      assert.deepEqual(error.position, { offset: 16, line: 1, column: 17 });
      return true;
    },
  );
  const invalid = api.validateSchema(
    "create table t(x int check (missing>0))",
    pg,
  );
  assert.equal(invalid.valid, false);
  assert.equal(invalid.complete, true);
  assert.equal(invalid.diagnostics[0].code, "UNKNOWN_COLUMN");
  const unknown = api.inferExpression("$1 + 1", pg);
  assert.equal(unknown.valid, null);
  assert.equal(unknown.complete, false);
  assert.equal(unknown.diagnostics[0].code, "UNBOUND_PARAMETER");
});
