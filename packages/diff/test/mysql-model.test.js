import { test } from "node:test";
import assert from "node:assert/strict";
import { DDLKit } from "sql-ddl-kit";
import { diff, diffSchemas } from "sql-ddl-kit-diff";

const config = { dialect: "mysql", version: "9.7" };
const mysqlDefiner = { user: "app", host: "localhost" };
const opts = { mysqlDefiner };
const product =
  "DELIMITER //\nCREATE DEFINER=`app`@`localhost` FUNCTION `multiply`(a int,\n b int) RETURNS int(11) DETERMINISTIC\nBEGIN\n RETURN a*b;\nEND//\nDELIMITER ;\n";
const a = "CREATE TABLE orders(id int);\n";
const b = "CREATE TABLE products(id int);\n";
test("MySQL models preserve arithmetic functions and surrounding tables", () => {
  const kit = new DDLKit(config).use(diff);
  for (const [source, desired, count] of [
    ["", product, 0],
    [a + b, a + product + b, 2],
  ]) {
    const left = kit.buildSchema(source),
      right = kit.buildSchema(desired);
    assert.equal(right.tables.length, count);
    assert.equal(right.objects.length, 1);
    const [fn] = right.objects;
    assert.equal(fn.object, "function");
    assert.deepEqual(fn.name, ["multiply"]);
    assert.deepEqual(fn.definer, mysqlDefiner);
    assert.deepEqual(fn.parameters, [
      { name: "a", dataType: "INT" },
      { name: "b", dataType: "INT" },
    ]);
    assert.equal(fn.returns, "INT(11)");
    assert.equal(fn.expression.kind, "Binary");
    assert.equal(fn.expression.operator, "*");
    assert.throws(() => {
      fn.definer.user = "other";
    });
    const expected = diffSchemas(source, desired, config, opts);
    assert.equal(fn.sql, expected.sql);
    for (const [from, to] of [
      [left, right],
      [left, desired],
      [source, right],
    ])
      assert.deepEqual(kit.diff(from, to, opts), expected);
    assert.deepEqual(kit.diff(right, right, opts), {
      identical: true,
      sql: "",
      risk: { level: null, changes: [] },
      rollbackSQL: "",
    });
    assert.throws(() => kit.diff(left, right), /mysqlDefiner/);
    assert.throws(
      () =>
        kit.diff(left, right, { mysqlDefiner: { ...mysqlDefiner, host: "%" } }),
      /DEFINER/,
    );
    assert.throws(() => kit.diff(right, left, opts), /manual review/);
  }
});
test("MySQL routine models reject mixed DDL and untrusted bodies", () => {
  const kit = new DDLKit(config).use(diff);
  for (const invalid of [
    product.replace("a*b", "a*c"),
    product.replace("a*b", "a + 42"),
    product + product,
    product + "DROP TABLE t;",
  ])
    assert.throws(() => kit.buildSchema(invalid));
  const changed = kit.buildSchema(product.replace("a*b", "a+b"));
  assert.throws(
    () => kit.diff(kit.buildSchema(product), changed, opts),
    /unchanged/,
  );
});
