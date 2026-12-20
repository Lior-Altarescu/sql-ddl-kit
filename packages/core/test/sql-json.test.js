import { expressionTargets } from "./expression-targets.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  generate,
  parse,
  parseExpression,
  inferExpression,
  validateSchema,
  SqlSyntaxError,
} from "../dist/index.js";
import { cases, rejected, ddl } from "./sql-json-cases.js";
for (const db of expressionTargets) {
  const pg = db.dialect === "postgresql";
  test(
    db.dialect +
      " " +
      db.version +
      " SQL/JSON path, result metadata, defaults and generation",
    () => {
      for (const [expr, dt, type] of cases(pg)) {
        const sql = ddl(pg, expr, dt);
        const ast = parseExpression(expr, db);
        if (!ast.sqlJson.construction)
          assert.equal(ast.jsonPaths[0].raw.startsWith("$.n"), true);
        const result = inferExpression(expr, db, {
          columns: { j: pg ? "jsonb" : "json", n: "integer" },
        });
        assert.equal(result.type, type, expr);
        assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
        if (dt === "bigint unsigned") assert.equal(result.tree.unsigned, true);
        if (dt === "varchar(512)") assert.equal(result.tree.length, 512);
        const out = generate(parse(sql, db), db);
        assert.equal(generate(parse(out, db), db), out);
        assert.equal(validateSchema(out, db).valid, true, expr);
      }
    },
  );
  test(
    db.dialect +
      " " +
      db.version +
      " rejects malformed and forbidden fallback clauses",
    () => {
      for (const expr of rejected(pg)) {
        let valid;
        try {
          valid = validateSchema(ddl(pg, expr, "text"), db).valid;
        } catch (e) {
          assert(e instanceof SqlSyntaxError);
          valid = false;
        }
        assert.equal(valid, false, expr);
      }
    },
  );
}
test("PostgreSQL SQL/JSON formatting, paths and PASSING arguments", () => {
  const db = { dialect: "postgresql" };
  for (const expr of [
    "JSON_QUERY(j FORMAT JSON,'$.n' RETURNING text FORMAT JSON KEEP QUOTES)",
    "JSON_QUERY(j FORMAT JSON ENCODING UTF8,'$.n' PASSING j FORMAT JSON AS x, n AS y WITH WRAPPER DEFAULT '[]' ON ERROR)",
    "JSON_VALUE(j, p RETURNING integer[])",
  ]) {
    const out = generate(parse(ddl(true, expr, "text"), db), db);
    assert.equal(generate(parse(out, db), db), out);
  }
  assert.equal(
    inferExpression("JSON_VALUE(j,p RETURNING integer[])", db, {
      columns: { j: "jsonb", p: "jsonpath" },
    }).type,
    "integer[]",
  );
});
test("PostgreSQL SQL/JSON constructors retain key, format and null behavior", () => {
  const db = { dialect: "postgresql" };
  for (const [x, type] of [
    ["json_array()", "json"],
    ["json_object(returning jsonb)", "jsonb"],
    [
      "json_object('a' value n,'b':j absent on null with unique keys returning jsonb)",
      "jsonb",
    ],
    ["json_array(n,j null on null returning text format json)", "text"],
    ["json_object('a' value j format json without unique)", "json"],
    ["json('[]' format json with unique keys)", "json"],
    ["json_scalar(n)", "json"],
    ["json_serialize(j)", "text"],
    ["json_object(array['x','v'])", "json"],
    ["json_object(array['x'],array['v'])", "json"],
  ]) {
    const out = generate(parse(ddl(true, x, "text"), db), db);
    assert.equal(generate(parse(out, db), db), out);
    const r = inferExpression(x, db, { columns: { n: "int", j: "jsonb" } });
    assert.equal(r.type, type, x + JSON.stringify(r.diagnostics));
  }
  for (const expr of [
    "json_value(j,'$.x' returning int default abs(n) on empty)",
    "json_value(j,'$.x' returning int default 'abc' on empty)",
    "json_value(j,'$.x' default (select 1) on empty)",
  ])
    assert.equal(
      inferExpression(expr, db, { columns: { n: "int", j: "jsonb" } }).valid,
      false,
      expr,
    );
});
