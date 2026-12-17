import test from "node:test";
import assert from "node:assert/strict";
import Ajv2020 from "ajv/dist/2020.js";
import Ajv7 from "ajv";
import formats from "ajv-formats";
import { buildSchema } from "sql-ddl-kit";
import { mapType, domainConstraints, nullable } from "../dist/types.js";
import { casesFor } from "../../core/test/types.js";

const mysql = { dialect: "mysql", version: "26.10" };
const pg = { dialect: "postgresql", version: "19" };
const ajv = formats(new Ajv2020());
const draft7 = formats(new Ajv7());
function column(type, o = pg, ddl = "") {
  const db = buildSchema(ddl + " CREATE TABLE test_table (v " + type + ")", o);
  const t = db.tables[0].columns[0].dataType;
  const warnings = [];
  const schema = mapType(
    t,
    db,
    o,
    (code) => warnings.push(code),
    db.tables[0].name,
  );
  return {
    schema,
    warnings,
    constraints: domainConstraints(t, db, o, db.tables[0].name),
  };
}
function accepts(schema, valid, invalid) {
  const check = ajv.compile(schema);
  for (const value of valid)
    assert.equal(
      check(value),
      true,
      JSON.stringify({ schema, value, errors: check.errors }),
    );
  for (const value of invalid)
    assert.equal(check(value), false, JSON.stringify({ schema, value }));
}

for (const target of [mysql, pg]) {
  test(
    target.dialect + " type catalog produces valid schemas for both drafts",
    () => {
      for (const type of casesFor(target).valid) {
        const { schema, warnings } = column(type, target);
        assert.deepEqual(warnings, [], type);
        assert.equal(ajv.validateSchema(schema), true, type);
        assert.equal(draft7.validateSchema(schema), true, type);
        assert.doesNotThrow(() => ajv.compile(schema), type);
        assert.doesNotThrow(() => draft7.compile(schema), type);
      }
    },
  );
}

test("SQL integer bounds, unsigned aliases and tinyint policy", () => {
  for (const [name, bits] of [
    ["int1", 8],
    ["int2", 16],
    ["int3", 24],
    ["int4", 32],
  ]) {
    const n = 2 ** (bits - 1);
    accepts(column(name, mysql).schema, [-n, n - 1], [n, -n - 1]);
    accepts(
      column(name + " unsigned", mysql).schema,
      [0, 2 * n - 1],
      [-1, 2 * n],
    );
  }
  accepts(column("tinyint(1)", mysql).schema, [-1, 0, 1, 2], [true]);
  const booleans = { ...mysql, serialization: { tinyint1: "boolean" } };
  for (const t of ["BOOLEAN", "TINYINT(1)"])
    accepts(column(t, booleans).schema, [true, false], [0, 1]);
  accepts(column("TINYINT(2)", booleans).schema, [0, 2], [false]);
  accepts(column("BOOL").schema, [true], [1]);
  accepts(column("int zerofill", mysql).schema, [0, 4294967295], [-1]);
  accepts(column("serial", pg).schema, [-2147483648, 2147483647], [2147483648]);
  accepts(column("year", mysql).schema, [0, 1901, 2155], [1, 1900, 2156]);
});

test("exact bigints check every boundary without floating point conversions", () => {
  for (const [type, target, min, max] of [
    ["bigint", pg, -(2n ** 63n), 2n ** 63n - 1n],
    ["serial", mysql, 0n, 2n ** 64n - 1n],
  ]) {
    const schema = column(type, target).schema;
    accepts(
      schema,
      [String(min), String(max), "0", "1"],
      [String(min - 1n), String(max + 1n), "1.2", "01", 1],
    );
    const validate = ajv.compile(schema);
    for (let p = 0n; p <= 20n; p++) {
      for (const edge of [10n ** p, min, max]) {
        for (const i of [edge - 10n ** p, edge + 10n ** p])
          assert.equal(validate(String(i)), i >= min && i <= max, String(i));
      }
    }
    const numeric = column(type, {
      ...target,
      serialization: { bigint: "integer" },
    });
    assert.deepEqual(numeric.warnings, ["UNSAFE_INTEGER"]);
    assert.equal(numeric.schema.type, "integer");
  }
});

test("exact decimal and numeric precision including negative and high PostgreSQL scales", () => {
  accepts(
    column("decimal(5,2)", mysql).schema,
    ["0", "123.45", "-999.99"],
    ["1000.00", "1.123", 1.2],
  );
  accepts(
    column("decimal(2,2) unsigned", mysql).schema,
    ["0.00", "0.99"],
    ["-0.99", "1.00"],
  );
  accepts(
    column("numeric(2,4)").schema,
    ["0", "0.0", "0.0099"],
    ["0.01", "0.00001", "1"],
  );
  accepts(
    column("numeric(3,-2)").schema,
    ["0", "100", "99900", "-1200"],
    ["1", "100000", "10.0"],
  );
  accepts(
    column("numeric").schema,
    ["123456789012345678901.987654321"],
    ["-", "NaN"],
  );
  accepts(
    column("decimal", mysql).schema,
    ["9999999999"],
    ["10000000000", "1.0"],
  );
  for (const t of ["decimal(8,2)", "decimal(8,2) unsigned"]) {
    const c = column(t, { ...mysql, serialization: { decimal: "number" } });
    assert.deepEqual(c.warnings, ["DECIMAL_PRECISION"]);
    assert.equal(c.schema.type, "number");
  }
  accepts(column("float unsigned", mysql).schema, [1.5], [-1]);
});

test("temporal values, UUIDs and binary codecs", () => {
  accepts(column("date").schema, ["2024-02-29"], ["2023-02-29"]);
  accepts(
    column("timestamp with time zone").schema,
    ["2025-01-01T12:10:55Z"],
    ["2025-01-01T12:10:55"],
  );
  accepts(column("timetz").schema, ["12:10:55Z"], ["12:10:55"]);
  accepts(
    column("datetime", mysql).schema,
    ["2025-01-01 12:10:55.123456"],
    ["2025-01-01"],
  );
  accepts(column("time", mysql).schema, ["-100:10:10"], ["12:69:20"]);
  accepts(column("time").schema, ["12:10:10"], ["-100:10:10"]);
  accepts(
    column("date", { ...pg, serialization: { dates: "string" } }).schema,
    ["infinity"],
    [1],
  );
  accepts(
    column("uuid").schema,
    ["bbbbbbbb-1111-4444-8888-111111111111"],
    ["uuid"],
  );
  accepts(column("bytea").schema, ["", "AQ==", "YQ0K"], ["not base64"]);
  accepts(
    column("blob", { ...mysql, serialization: { binary: "hex" } }).schema,
    ["ff00", ""],
    ["zz", "ffa"],
  );
  accepts(column("bit(3)").schema, ["010"], ["01", "0000", "abc"]);
  accepts(column("VARBIT(2)").schema, ["", "11"], ["111"]);
});

test("enum labels, SET and server escape policies", () => {
  const raw = String.raw`ENUM('a','b''c','d  ',"line\n","x\y")`;
  assert.deepEqual(column(raw, mysql).schema.enum, [
    "a",
    "b'c",
    "d",
    "line\n",
    "xy",
  ]);
  assert.equal(
    column(raw, { ...mysql, sqlMode: "NO_BACKSLASH_ESCAPES" }).schema.enum[3],
    "line\\n",
  );
  accepts(
    column("set('a','b')", mysql).schema,
    [[], ["b", "a"]],
    [["a", "a"], ["c"]],
  );
  const labels = column(
    '"Contributors"."Role"',
    pg,
    `create type "Contributors"."Role" as enum ('a''b','c ');`,
  );
  assert.deepEqual(labels.schema.enum, ["a'b", "c "]);
  assert.equal(
    column(raw, mysql, "SET sql_mode='NO_BACKSLASH_ESCAPES';").schema.enum[3],
    "line\\n",
  );
  const dotted = column(
    '"My.type"',
    pg,
    String.raw`set standard_conforming_strings=off; create type "My.type" as enum ('c\n','ok'); set standard_conforming_strings=on;`,
  );
  assert.deepEqual(dotted.schema.enum, ["c\n", "ok"]);
  const path = column(
    "state",
    pg,
    "create type public.state as enum ('normal'); create type contributors.state as enum ('contributors'); set search_path=contributors,public;",
  );
  assert.deepEqual(path.schema.enum, ["contributors"]);
});

test("nullable wrapping handles booleans, constants, refs and composite schemas", () => {
  assert.equal(nullable(true), true);
  assert.deepEqual(nullable(false), { type: "null" });
  assert.deepEqual(nullable({ type: "null" }), { type: "null" });
  accepts(nullable({ type: "string", enum: ["x"] }), ["x", null], ["y"]);
  accepts(
    nullable({ anyOf: [{ const: 2 }, { const: false }] }),
    [null, 2, false],
    [1],
  );
  assert.deepEqual(nullable({ type: "string", $ref: "#/$defs/y" }), {
    anyOf: [{ type: "string", $ref: "#/$defs/y" }, { type: "null" }],
  });
});

test("domains, inherited checks, nullability and array domains", () => {
  const ddl =
    "CREATE DOMAIN positive AS int NOT NULL DEFAULT 1 CHECK (VALUE>0); CREATE DOMAIN limited AS positive CHECK (VALUE<=10);";
  const c = column("limited", pg, ddl);
  assert.deepEqual(
    c.constraints.map((c) => c.kind),
    ["NotNull", "Default"],
  );
  accepts(c.schema, [1, 10], [0, 11]);
  const arr = column("limited[]", pg, ddl);
  assert.deepEqual(arr.constraints, []);
  accepts(arr.schema, [[1, 10], []], [[null], [0]]);
  accepts(column("text[2][2]").schema, [[["a", null]]], [["a"]]);
  assert.ok(
    column("loop", pg, "create domain loop as loop;").warnings.includes(
      "UNMAPPED_DOMAIN",
    ),
  );
});

test("catalog enums, discovered domains and plugin metadata", () => {
  const domain = {
    base: "int",
    declaration: "int",
    notNull: true,
    default: "5",
    checks: [
      { name: "positive", validated: true, expression: "VALUE > 0" },
      { name: "weird", validated: true, expression: "??" },
    ],
  };
  const o = {
    ...pg,
    catalogTypes: [
      { name: "count_value", domain },
      { name: "mood", visible: false, schema: "hr", labels: ["approved"] },
      { name: "bad", domain: { ...domain, declaration: "!!" } },
      { name: "empty", labels: [] },
      { name: "malformed", domain: { ...domain, declaration: "int) + (1" } },
      {
        name: "cast_only",
        domain: {
          base: "text",
          declaration: "varchar(3)",
          notNull: false,
          checks: [],
        },
      },
    ],
  };
  const c = column("count_value", o);
  assert.deepEqual(c.warnings, ["UNREPRESENTABLE_CHECK"]);
  assert.deepEqual(
    c.constraints.map((c) => c.kind),
    ["NotNull", "Default"],
  );
  accepts(c.schema, [5], [0]);
  assert.equal(column("cast_only", o).schema.maxLength, 3);
  assert.ok(column("bad", o).warnings.includes("UNMAPPED_DOMAIN"));
  assert.equal(column("empty", o).schema, false);
  assert.ok(column("malformed", o).warnings.includes("UNMAPPED_DOMAIN"));
  assert.deepEqual(column("hr.mood", o).schema.enum, ["approved"]);
  assert.deepEqual(column("mood", o).warnings, ["UNMAPPED_TYPE"]);
  assert.equal(column("public.count_value", o).schema.type, "integer");
  const plugin = {
    extension: "other",
    schema: "extras",
    types: [
      { name: "kind", labels: ["one"] },
      { schema: "extras", name: "other_type" },
    ],
  };
  assert.deepEqual(
    column("extras.kind", { ...pg, plugins: [plugin], extensions: ["other"] })
      .schema.enum,
    ["one"],
  );
});

test("unvalidated catalog checks affect new writes, not existing data", () => {
  const options = {
    ...pg,
    catalogTypes: [
      {
        name: "usable",
        domain: {
          base: "int",
          declaration: "int",
          notNull: true,
          default: "(SELECT some_fn())",
          checks: [{ name: "gate", expression: "VALUE > 0", validated: false }],
        },
      },
    ],
  };
  const rows = column("usable", options);
  assert.deepEqual(rows.warnings, ["NOT_VALID_CHECK"]);
  assert.equal(rows.constraints[1].kind, "Default");
  accepts(rows.schema, [-1, 0, 1], [null]);
  const writes = column("usable", { ...options, mode: "insert" });
  assert.deepEqual(writes.warnings, []);
  accepts(writes.schema, [1], [-1, 0, null]);
});

test("vector dimensions, explicit mappings and unknown type diagnostics", () => {
  accepts(
    column("vector(3)", mysql).schema,
    [[1], [1, 2, 3]],
    [[], [1, 2, 3, 4]],
  );
  assert.equal(column("vector", mysql).schema.maxItems, 2048);
  assert.deepEqual(column("vector(-1)").warnings, ["UNMAPPED_TYPE"]);
  assert.deepEqual(column("tinyint").warnings, ["UNMAPPED_TYPE"]);
  accepts(
    column("vector", pg, "create extension vector;").schema,
    [[1], [1, 2]],
    [[]],
  );
  const vector = column("public.vector(3)", pg, "create extension vector;");
  accepts(
    vector.schema,
    [[1, 2, 3]],
    [
      [1, 2],
      [1, null, 3],
    ],
  );
  const o = {
    ...pg,
    typeMappings: {
      abc: { type: "string", pattern: "^[a-z]+$" },
      blocked: false,
    },
  };
  const mapped = column("abc", o).schema;
  assert.notEqual(mapped, o.typeMappings.abc);
  accepts(mapped, ["abc"], ["0"]);
  assert.equal(column("blocked", o).schema, false);
  assert.deepEqual(column("constructor", o).warnings, ["UNMAPPED_TYPE"]);
});
