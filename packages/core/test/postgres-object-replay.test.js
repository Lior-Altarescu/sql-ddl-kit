import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "../dist/index.js";

const pg = { dialect: "postgresql", version: "18" };
function roundTrip(sql) {
  const generated = generate(parse(sql, pg), pg);
  assert.equal(generate(parse(generated, pg), pg), generated);
  return buildSchema(generated, pg);
}

test("ALTER SEQUENCE replaces matching positive or negative options only", () => {
  const initial =
    "CREATE SCHEMA app; CREATE SEQUENCE app.s START WITH 12 NO CYCLE INCREMENT BY 2;";
  const model = roundTrip(
    initial + "ALTER SEQUENCE app.s INCREMENT BY 3 CYCLE CACHE 10;",
  );
  assert.deepEqual(model.sequences[0].options, [
    "START WITH 12",
    "INCREMENT BY 3",
    "CYCLE",
    "CACHE 10",
  ]);
  assert.throws(
    () => parse("ALTER SEQUENCE app.s", pg),
    /Expected sequence options/,
  );
  assert.throws(
    () => buildSchema("ALTER SEQUENCE app.s NO CYCLE", pg),
    /Unknown sequence/,
  );
  assert.throws(
    () => buildSchema(initial + "ALTER SEQUENCE app.s CYCLE NO CYCLE", pg),
    /Duplicate sequence option/,
  );
});

test("enum additions preserve order, quoting and schema identity", () => {
  const initial =
    "CREATE SCHEMA app; CREATE TYPE app.status AS ENUM('ready','done');";
  const add = "ALTER TYPE app.status ADD VALUE ";
  const model = roundTrip(
    initial + add + "'it''s working' BEFORE 'done';" + add + "'archived';",
  );
  assert.deepEqual(model.types[0].values, [
    "'ready'",
    "'it''s working'",
    "'done'",
    "'archived'",
  ]);
  assert.throws(() => parse(add + "4", pg), /Expected enum label/);
  assert.throws(() => buildSchema(add + "'x'", pg), /Unknown enum/);
  assert.throws(
    () => buildSchema(initial + add + "'ready'", pg),
    /duplicate label/,
  );
  assert.throws(
    () => buildSchema(initial + add + "'cancelled' BEFORE 'unknown'", pg),
    /Unknown enum position/,
  );
});

test("partition override constraints extend inherited columns without mutating siblings", () => {
  const parent =
    "CREATE TABLE events(k int, v int DEFAULT 0) PARTITION BY LIST(k);";
  const model = roundTrip(
    parent +
      "CREATE TABLE east PARTITION OF events(v WITH OPTIONS DEFAULT 1 NOT NULL CHECK(v>0), CHECK(k=1)) FOR VALUES IN (1); CREATE TABLE west PARTITION OF events FOR VALUES IN (2);",
  );
  assert.match(
    generate(
      parse(
        parent +
          "CREATE TABLE east PARTITION OF events(v DEFAULT 1 NOT NULL) DEFAULT;",
        pg,
      ),
      pg,
    ),
    /"v" DEFAULT 1 NOT NULL/,
  );
  const attrs = (t) => model.getTable(t).columns[1].constraints;
  assert.deepEqual(
    attrs("east").map((x) => x.kind),
    ["Default", "NotNull", "Check"],
  );
  assert.equal(attrs("east")[0].expression, "1");
  assert.equal(model.getTable("east").constraints[0].kind, "Check");
  assert.equal(attrs("events")[0].expression, "0");
  assert.deepEqual(attrs("west"), attrs("events"));
  assert.throws(
    () =>
      buildSchema(
        parent +
          "CREATE TABLE bad PARTITION OF events(unknown NOT NULL) DEFAULT;",
        pg,
      ),
    /Unknown partition column/,
  );
});

test("LIKE copies defaults, generated expressions and checks while excluding unique keys", () => {
  const copy =
    "LIKE source INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING GENERATED";
  const source =
    "CREATE TABLE source(id INT NOT NULL UNIQUE, v INT DEFAULT 2, g INT GENERATED ALWAYS AS (v+1) STORED, CHECK (v>0), UNIQUE(v));";
  const model = roundTrip(
    source + "CREATE TABLE copy(" + copy + ", local INT);",
  );
  const dest = model.getTable("copy");
  assert.deepEqual(
    dest.columns.map((c) => c.name),
    ["id", "v", "g", "local"],
  );
  assert.deepEqual(
    dest.columns.flatMap((c) => c.constraints.map((k) => k.kind)),
    ["NotNull", "Default", "Generated"],
  );
  assert.deepEqual(
    dest.constraints.map((c) => c.kind),
    ["Check"],
  );
  assert.throws(
    () => parse("CREATE TABLE bad(x INT," + copy + ")", pg),
    /single leading LIKE/,
  );
  assert.throws(
    () => parse("CREATE TABLE bad(" + copy + "," + copy + ")", pg),
    /single leading LIKE/,
  );
  assert.throws(
    () => buildSchema("CREATE TABLE bad(" + copy + ")", pg),
    /Unknown table/,
  );
});
