import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { parse, generate, buildSchema } from "../dist/index.js";
const [id, image] = process.argv.slice(2);
const [db, version] = image.split(":");
const pg = db === "postgres";
const target = { dialect: pg ? "postgresql" : "mysql", version };
const sql = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? [
            "psql",
            "-XqAt",
            "-F",
            "|",
            "-U",
            "postgres",
            "-v",
            "ON_ERROR_STOP=1",
          ]
        : ["mysql", "-uroot", "-NBr", "ddl_test"]),
    ],
    { input, encoding: "utf8", stdio: "pipe" },
  )
    .trim()
    .replaceAll("\t", "|");
let seed = 17431;
function random(limit) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % limit;
}
const rows = [],
  expected = [];
for (let i = 1; i <= 32; i++) {
  const scale = random(5),
    precision = scale + 1 + random(8);
  const units = random(999) + 1;
  const price = BigInt(
    random(10 ** (precision - scale)) * 10 ** scale + random(10 ** scale),
  );
  function decimal(n) {
    const s = String(n).padStart(scale + 1, "0");
    return scale ? s.slice(0, -scale) + "." + s.slice(-scale) : s;
  }
  rows.push(`CREATE TABLE item_${i}(id INTEGER PRIMARY KEY,book_id INTEGER NOT NULL,units INTEGER NOT NULL CHECK(units>0),price DECIMAL(${precision},${scale}) NOT NULL, total DECIMAL(${precision + 3},${scale}) GENERATED ALWAYS AS (units*price) STORED,FOREIGN KEY(book_id) REFERENCES nodes(id));
 ALTER TABLE item_${i} ADD COLUMN note VARCHAR(${1 + random(120)});
 CREATE INDEX amount_${i} ON item_${i}(book_id,total);`);
  expected.push({
    i,
    units,
    price: decimal(price),
    total: decimal(price * BigInt(units)),
    precision,
    scale,
  });
}
const ddl = "CREATE TABLE nodes(id INTEGER PRIMARY KEY);" + rows.join("\n");
const model = buildSchema(ddl, target);
assert.equal(model.tables.length, 33);
assert.equal(model.relationships.length, 32);
for (const [name, source] of [
  ["original", ddl],
  ["regenerated_ddl", generate(parse(ddl, target), target)],
]) {
  const setup = pg
    ? `CREATE SCHEMA ${name};SET search_path TO ${name};`
    : `CREATE DATABASE ${name}; USE ${name};`;
  const values = expected
    .map(
      ({ i, units, price }) =>
        `INSERT INTO item_${i}(id,book_id,units,price) VALUES(1,1,${units},${price});SELECT ${i},total FROM item_${i};`,
    )
    .join("\n");
  const results = sql(
    setup +
      source +
      "INSERT INTO nodes VALUES(1);" +
      values +
      `SELECT table_name,numeric_precision,numeric_scale FROM information_schema.columns WHERE table_schema='${name}' AND column_name='total' ORDER BY table_name;`,
  ).split("\n");
  const metadata = expected
    .map(({ i, precision, scale }) => {
      const table = "item_" + i;
      const args = model.getTable(table).columns.find((c) => c.name === "total")
        .dataType.arguments;
      assert.deepEqual(args.map(Number), [precision + 3, scale]);
      return [table, ...args].join("|");
    })
    .sort();
  assert.deepEqual(
    results.slice(0, 32),
    expected.map(({ i, total }) => i + "|" + total),
  );
  assert.deepEqual(results.slice(32).sort(), metadata);
}
console.log(
  image,
  "32 seeded order-line migrations, decimal metadata and totals matched before and after generation",
);
