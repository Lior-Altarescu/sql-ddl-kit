import { test } from "node:test";
import assert from "node:assert/strict";
import {
  inferExpression,
  parseExpression,
  validateSchema,
} from "../dist/index.js";
import { readFileSync } from "node:fs";
const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
const columns = {
  n: "integer",
  s: "varchar(12)",
  d: "decimal(9,2)",
  j: "jsonb",
  a: "integer[]",
};
test("nested generated hashes preserve every intermediate type", () => {
  for (const target of [mysql, pg]) {
    const ddl = readFileSync(
      "test/complex/path-" + target.dialect + ".sql",
      "utf8",
    );
    const result = validateSchema(ddl, target);
    assert.equal(result.valid, true);
    const hash = result.expressions.find((e) => e.column === "edition_code");
    const chain = [];
    for (let node = hash.tree; node; node = node.children[0])
      chain.push(node.type);
    assert.deepEqual(
      chain,
      target === mysql
        ? ["varchar", "longtext", "longtext", "json"]
        : ["text", "bytea", "text", "text", "jsonb"],
    );
    assert.equal(hash.tree.length, 64);
    assert.deepEqual(hash.risks, []);
    assert.equal(hash.destinationSize.length, 64);
  }
});
test("implicit conversions show the promoted operand and original source", () => {
  const sql = "abs(n + 1.50)";
  const result = inferExpression(parseExpression(sql, pg), pg, {
    columns,
    destination: "smallint",
  });
  assert.equal(result.type, "numeric");
  const input = result.tree.children[0].children[0];
  assert.equal(input.type, "integer");
  assert.equal(input.convertedTo, "numeric");
  assert.equal(sql.slice(input.start.offset, input.end.offset), "n");
  assert.equal(result.conversion, "assignment");
  assert.ok(result.risks.includes("rounding"));
  const my = inferExpression("s + 1", mysql, { columns });
  assert.equal(my.type, "double");
  assert.equal(my.tree.children[0].convertedTo, "double");
});
test("mysql decimal propagation and string widths", () => {
  for (const [sql, precision, scale] of [
    ["n/2", 14, 4],
    ["n*d", 19, 2],
    ["d/2", 13, 6],
    ["round(abs(d),1)", 9, 1],
    ["case when n then d else n end", 12, 2],
  ]) {
    const r = inferExpression(sql, mysql, { columns });
    assert.deepEqual(
      [r.type, r.tree.precision, r.tree.scale],
      ["decimal", precision, scale],
      sql,
    );
  }
  const r = inferExpression("SHA2(lower(s),256)", mysql, {
    columns,
    destination: "char(32)",
  });
  assert.deepEqual(r.risks, ["truncation"]);
  assert.equal(
    inferExpression("s", mysql, { columns, destination: "int" }).conversion,
    "runtime",
  );
});
test("PostgreSQL branch resolution, arrays, JSON, intervals and vector operators", () => {
  const target = { ...pg, extensions: ["vector"] };
  for (const [expr, type] of [
    ["ARRAY[n,2::bigint]", "bigint[]"],
    ["a[1]", "integer"],
    ["j -> 'a'", "jsonb"],
    ["j ->> 'a'", "text"],
    ["date '2025-01-01' + interval '1 day'", "timestamp without time zone"],
    ["v <-> v", "double precision"],
    ["COALESCE(NULL, n, d)", "numeric"],
    ["CASE WHEN n>0 THEN TRUE ELSE FALSE END", "boolean"],
  ]) {
    const r = inferExpression(expr, target, {
      columns: { ...columns, v: "vector(3)" },
    });
    assert.equal(r.valid, true, expr);
    assert.equal(r.type, type, expr);
  }
});
test("invalid operands, conditions, assignments and implicit input literals", () => {
  for (const [expr, code] of [
    ["n+s", "OPERATOR_TYPE_MISMATCH"],
    ["coalesce(s,n)", "INCOMPATIBLE_BRANCH_TYPES"],
    ["n IS TRUE", "INVALID_CONDITION"],
    ["case when n then 1 end", "INVALID_CONDITION"],
    ["n + 'bad'", "INVALID_LITERAL"],
    ["n::date", "INVALID_CAST"],
    ["coalesce(n,'bad')", "INVALID_LITERAL"],
    ["'2147483648'::int", "INVALID_LITERAL"],
  ]) {
    const r = inferExpression(expr, pg, { columns });
    assert.equal(r.valid, false, expr);
    assert.equal(r.diagnostics[0].code, code, expr);
  }
  assert.equal(
    inferExpression("j->>'x'", pg, { columns, destination: "int" }).conversion,
    "explicit",
  );
  assert.equal(
    inferExpression("(j->>'x')::int", pg, { columns, destination: "int" })
      .valid,
    true,
  );
});
test("bind types can be supplied separately from SQL", () => {
  for (const [target, expr, parameters, type] of [
    [mysql, "?+?", ["int", "decimal"], "decimal"],
    [pg, "$2 + $1", ["integer", "bigint"], "bigint"],
  ]) {
    assert.equal(inferExpression(expr, target, { parameters }).type, type);
    assert.equal(inferExpression(expr, target).valid, null);
  }
});
test("assignment and explicit casts differ for generated columns", () => {
  const ddl = (expr) =>
    "CREATE TABLE t(ts timestamp,y text GENERATED ALWAYS AS (" +
    expr +
    ") STORED);";
  assert.equal(validateSchema(ddl("ts"), pg).valid, true);
  assert.equal(
    validateSchema(ddl("ts::text"), pg).diagnostics[0].code,
    "NON_IMMUTABLE_CAST",
  );
  assert.equal(
    validateSchema("CREATE TABLE t (n int CHECK(n+1))", pg).valid,
    false,
  );
  assert.equal(
    validateSchema("CREATE TABLE t (n int DEFAULT 'bad')", pg).valid,
    false,
  );
});
