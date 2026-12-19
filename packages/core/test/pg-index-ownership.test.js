import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "sql-ddl-kit";
const pg = { dialect: "postgresql", version: "18" };
test("PostgreSQL index adoption validates ownership and consumes standalone indexes", () => {
  const create = "CREATE TABLE t(id INT);";
  const add = "ALTER TABLE t ADD UNIQUE USING INDEX idx;";
  const source = create + "CREATE UNIQUE INDEX idx ON t USING btree(id);" + add;
  assert.match(generate(parse(source, pg), pg), /UNIQUE USING INDEX "idx"/);
  const model = buildSchema(source, pg);
  assert.equal(model.indexes.length, 0);
  assert.equal(model.tables[0].constraints[0].name, "idx");
  for (const index of [
    "",
    "CREATE INDEX idx ON t(id);",
    "CREATE UNIQUE INDEX idx ON t(id DESC);",
    "CREATE UNIQUE INDEX idx ON t(id) WHERE id>0;",
    "CREATE UNIQUE INDEX idx ON t USING hash(id);",
  ]) {
    assert.throws(
      () => buildSchema(create + index + add, pg),
      /index|USING INDEX/,
    );
  }
});
test("CHECK NO INHERIT precedes NOT VALID and remains PostgreSQL-specific", () => {
  const source =
    "ALTER TABLE t ADD CONSTRAINT pos CHECK(id>0) NO INHERIT NOT VALID;";
  assert.match(generate(parse(source, pg), pg), /NO INHERIT NOT VALID/);
  assert.throws(() => parse(source, { dialect: "mysql", version: "9.7" }));
});

test("PostgreSQL foreign keys preserve constraint timing without consuming NOT NULL or NOT VALID", () => {
  const create =
    "CREATE TABLE t(id INT REFERENCES parent(id) ON DELETE CASCADE ";
  for (const timing of [
    "DEFERRABLE INITIALLY DEFERRED",
    "NOT DEFERRABLE INITIALLY IMMEDIATE",
    "DEFERRABLE",
    "NOT NULL",
  ]) {
    const sql = generate(parse(create + timing + ")", pg), pg);
    assert.ok(sql.includes("ON DELETE CASCADE " + timing));
  }
  assert.match(
    generate(parse(create + "INITIALLY DEFERRED)", pg), pg),
    /DEFERRABLE INITIALLY DEFERRED/,
  );
  for (const timing of [
    "NOT DEFERRABLE INITIALLY DEFERRED",
    "DEFERRABLE DEFERRABLE",
    "INITIALLY IMMEDIATE INITIALLY DEFERRED",
    "INITIALLY",
  ]) {
    assert.throws(() => parse(create + timing + ")", pg));
  }
  assert.throws(() =>
    parse(create + "DEFERRABLE)", { dialect: "mysql", version: "9.7" }),
  );
});
