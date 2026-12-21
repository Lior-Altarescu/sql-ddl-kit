import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDomainValue, validateSchema } from "../dist/index.js";
const pg = { dialect: "postgresql" };
test("domain chains preserve base type, inherited checks and default failure timing", () => {
  const r = validateSchema(
    `CREATE DOMAIN price AS integer DEFAULT 5 NOT NULL CHECK(value>0);
 CREATE DOMAIN sale AS price CONSTRAINT cap CHECK(value<=10);
 CREATE DOMAIN public.code AS varchar(5) CHECK(length(value)=5);
 CREATE TABLE t(a sale DEFAULT -1,b code DEFAULT 'ab', c int generated always as (a+1) stored)`,
    pg,
  );
  assert.equal(r.valid, true, JSON.stringify(r.diagnostics));
  const d = r.columns[0].domain;
  assert.equal(d.default, "5");
  assert.equal(d.base, "integer");
  assert.deepEqual(checkDomainValue(d, null).violations, ["NOT NULL"]);
  assert.deepEqual(checkDomainValue(d, 12).violations, ["cap"]);
  assert.equal(checkDomainValue(d, 2).valid, true);
  assert.deepEqual(
    r.expressions.map((e) => e.risks),
    [["domain-violation:price_check"], ["domain-violation:code_check"], []],
  );
  assert.equal(r.columns[1].domain.declaration, "character varying(5)");
  assert.throws(
    () => validateSchema("create domain d as d;create table t(x d)", pg),
    /Cyclic/,
  );
});
test("SQL three-valued domain checks defer unsupported constructs", () => {
  function decide(expression, value) {
    return checkDomainValue({ checks: [{ name: "c", expression }] }, value)
      .valid;
  }
  for (const [expr, x, expected] of [
    ["value between 1 and 4", 1, true],
    ["value between 1 and 4", null, true],
    ["value between 1 and 4", "a", null],
    ["value is not null", null, false],
    ["value is null", null, true],
    ["value >= 3 AND value < 9", 2, false],
    ["value <> 2 OR value = 0", 2, false],
    ["value != 1 OR value < 0", 3, true],
    ["value::numeric > (1)::integer", 2, true],
    ["value::text = 'a''b'", "a'b", true],
    ["value::integer>1", null, true],
    ["length(VALUE)=5", null, true],
    ["char_length(value)=3", "😀ab", true],
    ["value = null", 4, true],
    ["value = 1", "a", null],
    ["value = 1.23", 1, null],
    ["value ~ 'a'", "a", null],
    ["value +", 1, null],
    ["unknown_fn(value)>1", 3, null],
    ["value::integer>0", "1", null],
    ["value * 2 > 1", 3, null],
    ["value > 'b'", "c", null],
    ["length(value)=1", 1, null],
    ["-value<1", "abc", null],
    ["value AND value", true, true],
    ["value OR value", false, false],
    ["value > 1 AND value < 4", null, true],
    ["value >= 1 AND value <= 10", 5, true],
  ])
    assert.equal(decide(expr, x), expected, expr);
});
test("domain DDL checks require boolean results and assignable defaults", () => {
  for (const sql of [
    "create domain age as integer check(value+1)",
    "create domain age as integer default 'oops'",
    "create domain age as integer check(missing>0)",
  ])
    assert.equal(validateSchema(sql, pg).valid, false, sql);
  const r = validateSchema("create domain age as int check(value>=0)", pg);
  assert.equal(r.domainExpressions[0].type, "boolean");
});
