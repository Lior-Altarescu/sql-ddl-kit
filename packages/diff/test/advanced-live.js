import assert from "node:assert/strict";
import { diffSchemas } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const config = { dialect, version };
const pg = dialect === "postgresql";
const db = connectSession(id, pg, "ddl_test");

const definition = (expression, limit, predicate, key = expression) =>
  "CREATE TABLE discounts(id INT PRIMARY KEY, price INT, fee INT, net INT GENERATED ALWAYS AS (" +
  expression +
  ") STORED, CONSTRAINT ck_net CHECK (" +
  expression +
  " <= " +
  limit +
  "));" +
  "CREATE INDEX by_net ON discounts ((" +
  key +
  "))" +
  (pg ? " WHERE " + predicate : "") +
  ";";
const source = definition("ABS(price) + COALESCE(fee,0)", 100, "price != 0");
const equivalent = definition(
  "abs((price)) + coalesce((fee),(0))",
  100,
  "((price) <> (0))",
);
const changed = definition(
  "abs(price) + coalesce(fee,0)",
  90,
  "price > 0",
  "abs(price) - coalesce(fee,0)",
);
const reset = async (ddl) => {
  await db.execute(
    "DROP TABLE IF EXISTS discounts;" +
      ddl +
      "INSERT INTO discounts(id,price,fee) VALUES (1,-4,2),(2,3,NULL)",
  );
};
const snapshot = async () => {
  const metadata = await db.query(
    pg
      ? "SELECT indexdef,pg_get_constraintdef(c.oid) AS def FROM pg_indexes CROSS JOIN pg_constraint c WHERE indexname='by_net' AND conname='ck_net'"
      : "SHOW CREATE TABLE discounts",
  );
  assert.equal(metadata.length, 1);
  const rows = await db.query("SELECT id,net FROM discounts ORDER BY id");
  assert.deepEqual(
    rows.map((r) => Number(r.net)),
    [6, 3],
  );
  return { metadata, rows };
};
try {
  assert.equal(diffSchemas(source, equivalent, config).identical, true);
  await reset(equivalent);
  const old = await snapshot();
  await reset(source);
  assert.deepEqual(await snapshot(), old);
  const plan = diffSchemas(source, changed, config);
  assert.match(plan.sql, /CREATE INDEX/);
  assert.match(plan.sql, /CHECK/);
  await db.execute(plan.sql);
  const actual = await snapshot();
  await assert.rejects(
    db.execute("INSERT INTO discounts VALUES(3,95,0,DEFAULT)"),
    /ck_net/i,
  );
  await reset(changed);
  assert.deepEqual(actual, await snapshot());
  console.log(
    dialect,
    version,
    "functional indexes, generated values and CHECK enforcement matched",
  );
} finally {
  await db.close();
}
