import { test } from "node:test";
import assert from "node:assert/strict";
import { generateJsonSchema as generate } from "../dist/index.js";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { jsonTable, editions, validateRows } from "./json-cases.js";

for (const dialect of ["mysql", "postgresql"])
  test(
    dialect +
      " JSON paths preserve dotted, Unicode and prototype keys and stop at array indexes",
    () => {
      validateRows(
        jsonTable(dialect === "postgresql"),
        { dialect },
        editions.map((doc, id) => ({ id, doc, v0: null, v1: null, v2: null })),
      );
    },
  );
test("bounded inference survives deep paths and broad lists without restricting payloads", () => {
  const target = { dialect: "mysql", jsonColumns: "inferred" };
  for (const [paths, limit] of [
    [["$" + ".x".repeat(3000)], true],
    [["$" + ".x".repeat(32)], false],
    [Array.from({ length: 300 }, (_, i) => "$.k" + i + ".leaf"), true],
    [Array.from({ length: 258 }, (_, i) => "$.k" + i), true],
  ]) {
    const sql =
      "create table t(j json not null,x json as (json_extract(j," +
      paths.map((p) => "'" + p + "'").join(",") +
      ")))";
    const result = generate(sql, target);
    assert.deepEqual(
      result.diagnostics.map((d) => d.code),
      limit ? ["JSON_HINT_LIMIT"] : [],
    );
    const schema = JSON.parse(JSON.stringify(result.schemas.t));
    const validate = new Ajv2020({ strict: true }).compile(schema);
    assert.ok(validate({ j: { x: 1 }, x: null }));
    assert.ok(validate({ j: ["scalar"], x: false }));
  }
});
test("special SQL column names require actual keys and enforce values in both drafts", () => {
  for (const [draft, A] of [
    ["7", Ajv],
    ["2020-12", Ajv2020],
  ]) {
    for (const key of [
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
    ]) {
      const sql = 'create table t("' + key + '" int)';
      for (const mode of ["select", "insert"]) {
        const doc = generate(sql, { dialect: "postgresql", draft, mode })
          .schemas.t;
        const v = new A({ strict: true }).compile(
          JSON.parse(JSON.stringify(doc)),
        );
        assert.equal(v({}), mode === "insert");
        assert.ok(v({ [key]: null }));
        assert.ok(v({ [key]: 42 }));
        assert.ok(!v({ [key]: "42" }));
        assert.ok(!v({ [key + "X"]: 42 }));
      }
    }
  }
});
test("dotted SQL names never silently share the same column override", () => {
  const sql =
    'CREATE TABLE "a.b"(c jsonb not null); CREATE TABLE a ("b.c" jsonb not null)';
  const pg = { dialect: "postgresql" };
  assert.deepEqual(Object.keys(generate(sql, pg).schemas), ["a.b", "a"]);
  assert.throws(
    () => generate(sql, { ...pg, overrides: { "a.b.c": { type: "string" } } }),
    /Ambiguous column override: a.b.c/,
  );
});
