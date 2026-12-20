import assert from "node:assert/strict";
import test from "node:test";
import { parseExpression } from "../dist/index.js";
import { cases, regenerate, invalid } from "./table-function-fixtures.js";
import { expressionTargets } from "./expression-targets.js";
for (const db of expressionTargets)
  test(db.dialect + " " + db.version + " table functions", () => {
    const pg = db.dialect === "postgresql";
    for (const sql of cases(pg)) {
      const encoded = regenerate(sql, db);
      assert.equal(regenerate(encoded, db), encoded);
    }
    for (const from of [
      ...invalid(pg),
      "json_table('[]',p columns(x integer path '$')) j",
      "json_table('[]','$' columns(x integer path p)) j",
      "json_table('[]','$' columns(x integer path '$' null on empty null on empty)) j",
      "json_table('[]','$' columns(x integer path '$' null on error null on error)) j",
      "json_table('[]','$' " +
        "columns(nested '$' ".repeat(151) +
        "columns(x int path '$')" +
        ")".repeat(152) +
        " j",
      ...(pg
        ? [
            "generate_series(1,3)+1",
            "unnest(array[1]) with ordinality t(n int)",
            "unnest(array[1]) as t(",
            "rows from ()",
          ]
        : [
            "lateral json_table('[]','$' columns(i for ordinality)) j",
            "json_table('[]','$' columns(i for ordinality))",
          ]),
    ])
      assert.throws(
        () => parseExpression("(select 1 from " + from + ")", db),
        { name: "SqlSyntaxError" },
        from,
      );
  });
for (const db of expressionTargets)
  test(
    db.dialect +
      " " +
      db.version +
      " JSON_TABLE paths use their local nesting context",
    () => {
      const pg = db.dialect === "postgresql";
      const sql =
        "(select x from json_table(doc, '$.data[*]' columns(idx for ordinality,nested path '$.items[*]' columns(x int path '$.value'" +
        (pg ? ', "nested.key" int' : "") +
        "))) j)";
      const call = parseExpression(sql, db).select.from.functions[0].call;
      assert.deepEqual(
        call.jsonPaths.map((p) => p.raw),
        [
          "$.data[*]",
          "$.items[*]",
          "$.value",
          ...(pg ? ['$."nested.key"'] : []),
        ],
      );
    },
  );
test("JSON_TABLE unrecognized literals remain in the column AST", () => {
  const call = parseExpression(
    "(select x from json_table(doc, '$' columns(x int path E'$.x')) j)",
    { dialect: "postgresql" },
  ).select.from.functions[0].call;
  assert.equal(call.sqlJson.tableColumns[0].path, "E'$.x'");
  assert.equal(call.jsonPaths.length, 1);
});
