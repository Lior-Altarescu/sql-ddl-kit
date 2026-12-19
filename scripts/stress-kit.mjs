import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { DDLKit } from "sql-ddl-kit";
import { diff } from "sql-ddl-kit-diff";
import { jsonSchema } from "sql-ddl-kit-json-schema";

assert.ok(global.gc, "Run node --expose-gc scripts/stress-kit.mjs");

// Keep the kit and plugin options alive while dropping each pair of schemas.
// Count model reachability directly. Heap and RSS fluctuate with JIT and GC.
for (const dialect of ["mysql", "postgresql"]) {
  const kit = new DDLKit({ dialect }).use(jsonSchema).use(diff);
  const other = new DDLKit({ dialect }).use(diff).use(jsonSchema);
  const refs = [];
  const options = Object.freeze(
    dialect === "mysql"
      ? { mysqlDefiner: { user: "app", host: "localhost" } }
      : {},
  );
  const routine =
    dialect === "mysql"
      ? "DELIMITER //\nCREATE DEFINER=`app`@`localhost` FUNCTION `multiply`(x int, y int) RETURNS int DETERMINISTIC\nBEGIN RETURN x*y; END//\nDELIMITER ;\n"
      : "CREATE FUNCTION multiply(x int, y int) RETURNS integer LANGUAGE sql RETURN x*y;";

  function exercise(i) {
    const name = "t" + i;
    const sql =
      "CREATE TABLE " + name + "(id INT PRIMARY KEY, payload JSON);\n";
    const extended = i % 10 === 0;
    const desired =
      sql + (extended ? routine : "CREATE INDEX ix ON " + name + "(id);");
    const a = kit.buildSchema(sql),
      b = kit.buildSchema(desired);
    assert.equal(kit.validate(a).valid, true);
    assert.equal(kit.validate(b).complete, !extended);
    assert.deepEqual(Object.keys(kit.jsonSchema(b).schemas), [name]);
    const result = kit.diff(a, b, options);
    assert.equal(result.identical, false);
    if (i < 10) {
      assert.deepEqual(result, other.diff(sql, desired, options));
      assert.throws(() => other.jsonSchema(b), /this DDLKit/);
      assert.throws(() => other.diff(a, b), /this DDLKit/);
      assert.throws(() => kit.buildSchema(sql + "CREATE TABLE broken("));
    }
    refs.push(new WeakRef(a), new WeakRef(b));
  }

  for (let i = 0; i < 1000; i++) {
    exercise(i);
    if (i % 100 === 99) await setImmediate();
  }
  for (let i = 0; i < 3; i++) {
    await setImmediate();
    global.gc();
  }
  const retained = refs.filter((ref) => ref.deref()).length;
  console.log({ dialect, created: refs.length, retained });
  assert.equal(retained, 0);
  assert.equal(kit.diff("", "", options).identical, true);
}
