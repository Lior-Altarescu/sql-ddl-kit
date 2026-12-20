import { test } from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv/dist/2020.js";
import { parseExpression } from "sql-ddl-kit";
import { applyCheck } from "../dist/checks.js";

function translate(
  sql,
  initial = { n: { type: "integer" } },
  dialect = "postgresql",
) {
  const target = { dialect };
  const properties = { ...initial };
  const warnings = [];
  applyCheck(
    parseExpression(sql, target),
    properties,
    target,
    (code, message) => warnings.push({ code, message }),
  );
  return { properties, warnings };
}

function mapped(sql, initial, dialect) {
  const { properties, warnings } = translate(sql, initial, dialect);
  assert.deepEqual(warnings, [], sql);
  return properties;
}

test("Numeric checks intersect native ranges and preserve original mappings", () => {
  const original = Object.freeze({ type: "integer", minimum: 0, maximum: 255 });
  const props = mapped(
    "((N BETWEEN -2 AND +20) AND n >= -10) && n <= 8",
    { n: original },
    "mysql",
  );
  assert.deepEqual(props.n, { type: "integer", minimum: 0, maximum: 8 });
  assert.deepEqual(mapped("2 < n AND (n) < (8)").n, {
    type: "integer",
    exclusiveMinimum: 2,
    exclusiveMaximum: 8,
  });
  assert.deepEqual(mapped("a >= -1.25", { a: { type: "number" } }).a, {
    type: "number",
    minimum: -1.25,
  });
  assert.deepEqual(mapped("n = 1 AND n = 2 AND n = 3").n, {
    type: "integer",
    const: 1,
    allOf: [{ const: 2 }, { const: 3 }],
  });
  const range = mapped("n = 1 OR (n >= 3 OR n < -4)").n;
  const validate = new Ajv().compile(range);
  for (const n of [-5, 1, 3]) assert.ok(validate(n));
  for (const n of [-4, 0, 2]) assert.equal(validate(n), false);
});

test("IN, equality and inequality preserve SQL literal types and deduplicate enums", () => {
  const title = { type: "string" };
  const state = mapped("title IN ('it''s', 'next', 'next')", { title }).title;
  assert.deepEqual(state.enum, ["it's", "next"]);
  assert.deepEqual(mapped("n IN (1)").n.enum, [1]);
  assert.deepEqual(mapped("n IN (2,1,1)").n.enum, [2, 1]);
  assert.deepEqual(mapped("n <> 1").n.not, { const: 1 });
  assert.deepEqual(mapped("n != 2").n.not, { const: 2 });
  assert.deepEqual(
    mapped("TRUE = flag OR flag = false", { flag: { type: "boolean" } }).flag
      .anyOf,
    [{ const: true }, { const: false }],
  );
  const overlap = mapped("n IN (2,3)", {
    n: { type: "integer", enum: [1, 2] },
  }).n;
  const validate = new Ajv().compile(overlap);
  assert.equal(validate(2), true);
  assert.equal(validate(1), false);
  assert.equal(validate(3), false);
});

test("CHAR_LENGTH maps code point bounds and preserves narrower VARCHAR caps", () => {
  const text = { s: { type: "string", maxLength: 9 } };
  for (const [sql, expected] of [
    ["CHAR_LENGTH(s) = 3", { minLength: 3, maxLength: 3 }],
    ["length(s) >= 5", { minLength: 5 }],
    ["5 > character_length(s)", { maxLength: 4 }],
    ["length(s) <= 4", { maxLength: 4 }],
    ["length(s) > 3", { minLength: 4 }],
    ["length(s) <= 15", {}],
  ]) {
    assert.deepEqual(mapped(sql, text).s, { ...text.s, ...expected }, sql);
  }
  assert.equal(mapped("CHAR_LENGTH(s)>1", text, "mysql").s.minLength, 2);
});

test("Unsupported CHECKs warn without guessing, including NULL, coercions and SQL collations", () => {
  const initial = {
    n: { type: "integer" },
    s: { type: "string" },
    j: true,
    other: { type: "integer" },
  };
  for (const [sql, dialect] of [
    ["lower(s) = 'xyz'"],
    ["length(s) > 1", "mysql"],
    ["length(s,s) > 1"],
    ["length(s) > 1.5"],
    ["length(n) > 2"],
    ["length(s) < 0"],
    ["length(s) <> 1"],
    ["s IN ('abc','xyz')", "mysql"],
    ["s > 'xyz'"],
    ["s LIKE 'x%'"],
    ["n = 99999999999999999"],
    ["n IN (1,NULL)"],
    ["n BETWEEN 1 AND other"],
    ["n > other"],
    ["n IS NOT NULL"],
    ["n IS DISTINCT FROM 3"],
    ["n > '1'"],
    ["n = -other"],
    ["n > 1 OR other > 2"],
    ["n OR other"],
    ["n > 1 OR other"],
    ["t.n >= 1"],
    ["(n + 1) > 2"],
    ["missing > 0"],
    ["missing > 0", "mysql"],
    ["j = 1"],
    ["constructor > 0"],
    ["s = 'a\\b'"],
  ]) {
    const { properties, warnings } = translate(sql, initial, dialect);
    assert.deepEqual(properties, initial, sql);
    assert.equal(warnings.length, 1, sql);
    assert.equal(warnings[0].code, "UNREPRESENTABLE_CHECK", sql);
    assert.match(warnings[0].message, /CHECK at 1:\d+/, sql);
  }
  const partial = translate("n >= 2 AND other > n", initial);
  assert.equal(partial.properties.n.minimum, 2);
  assert.equal(partial.warnings.length, 1);
});
test("PostgreSQL BETWEEN SYMMETRIC preserves either order of literal bounds", () => {
  for (const sql of [
    "n BETWEEN SYMMETRIC 7 AND -2",
    "n BETWEEN SYMMETRIC -2 AND 7",
  ]) {
    assert.deepEqual(mapped(sql).n, {
      type: "integer",
      minimum: -2,
      maximum: 7,
    });
  }
  assert.equal(translate("n BETWEEN SYMMETRIC 5 AND other").warnings.length, 1);
});
