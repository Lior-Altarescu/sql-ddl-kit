import assert from "node:assert/strict";
import { test } from "node:test";
import Ajv from "ajv/dist/2020.js";
import { generateJsonSchema } from "../dist/index.js";

const pg = { dialect: "postgresql", version: "19" };
function domain(name, declaration, expression, extra = {}) {
  return {
    name,
    schema: "literary",
    visible: false,
    ...extra,
    domain: {
      base: declaration,
      declaration,
      notNull: true,
      checks: expression ? [{ name: "test", validated: true, expression }] : [],
    },
  };
}
test("explicit search path rebinds catalog names without rebinding stored domain bases", () => {
  const options = {
    ...pg,
    catalogTypes: [
      { name: "mood", schema: "public", labels: ["common"], visible: true },
      { name: "mood", schema: "literary", labels: ["private"], visible: false },
      domain("score", "integer", "VALUE > 0", {
        schema: "public",
        visible: true,
      }),
      domain("score", "integer", "VALUE BETWEEN 5 AND 10"),
      domain("rank", "literary.score", "((VALUE)::integer < 9)"),
      domain("pinned", "mood"),
    ],
  };
  const { schemas, diagnostics } = generateJsonSchema(
    `
 CREATE TABLE base (m mood NOT NULL);
 SET search_path=literary,public;
 CREATE TABLE public.reviews(m mood not null,n score,rank literary.rank,p literary.pinned);
 SET search_path=public,literary;
 CREATE TABLE common(m mood NOT NULL);
 SET search_path=DEFAULT;
 CREATE TABLE reset_path(m mood NOT NULL);`,
    options,
  );
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(schemas.base.properties.m.enum, ["common"]);
  assert.deepEqual(schemas["public.common"].properties.m.enum, ["common"]);
  assert.deepEqual(schemas.reset_path.properties.m.enum, ["common"]);
  const check = new Ajv({ strict: true }).compile(schemas["public.reviews"]);
  const row = { m: "private", n: 5, rank: 8, p: "common" };
  assert.ok(check(row));
  for (const x of [
    { m: "common" },
    { p: "private" },
    { n: 4 },
    { rank: 9 },
    { rank: 4 },
    { rank: null },
  ])
    assert.ok(!check({ ...row, ...x }));
});
test("catalog and DDL declarations respect search order, including quoted schemas", () => {
  const options = {
    ...pg,
    catalogTypes: [
      { name: "mood", schema: "A.B", visible: false, labels: ["first"] },
    ],
  };
  const { schemas } = generateJsonSchema(
    `
 CREATE TYPE public.mood AS ENUM ('second');
 SET search_path="A.B",public;
 CREATE TABLE public.r (a mood NOT NULL,b public.mood NOT NULL);
 SET search_path=absent,public;
 CREATE TABLE public.s (a mood NOT NULL);`,
    options,
  );
  assert.deepEqual(schemas["public.r"].properties.a.enum, ["first"]);
  assert.deepEqual(schemas["public.r"].properties.b.enum, ["second"]);
  assert.deepEqual(schemas["public.s"].properties.a.enum, ["second"]);
});
test("unrepresentable casts stay diagnostic and integer domain checks retain inherited ranges", () => {
  const options = {
    ...pg,
    catalogTypes: [
      domain("cast_text", "text", "VALUE = 'abc'"),
      domain("unrelated", "integer", "(1::integer) < 4"),
      domain("decimal_cast", "integer", "VALUE::numeric < 2"),
      domain(
        "nested",
        "int",
        "((VALUE)::integer >= 1) AND ((VALUE)::integer <= 3)",
      ),
    ],
  };
  const { diagnostics, schemas } = generateJsonSchema(
    "CREATE TABLE t(a literary.cast_text,b literary.unrelated,c literary.decimal_cast,d literary.nested)",
    options,
  );
  assert.deepEqual(
    diagnostics.map((d) => [d.column, d.code]),
    [
      ["b", "UNREPRESENTABLE_CHECK"],
      ["c", "UNREPRESENTABLE_CHECK"],
    ],
  );
  assert.deepEqual(schemas.t.properties.d, {
    type: "integer",
    minimum: 1,
    maximum: 3,
  });
});
test("pgvector float overflow, unbounded dimensions and half precision under both signs", () => {
  const { schemas } = generateJsonSchema(
    "CREATE EXTENSION vector; CREATE TABLE t(v vector NOT NULL, h halfvec(1) NOT NULL)",
    pg,
  );
  const check = new Ajv({ strict: true }).compile(schemas.t);
  for (const sign of [1, -1]) {
    assert.ok(
      check({ v: [sign * 3.4028235677973366e38], h: [sign * 65519.998] }),
    );
    assert.ok(!check({ v: [sign * 3.402823567797337e38], h: [0] }));
    assert.ok(!check({ v: [0], h: [sign * 65519.998046875] }));
  }
  assert.ok(check({ v: Array(16000).fill(0), h: [1] }));
  assert.ok(!check({ v: Array(16001).fill(0), h: [1] }));
});
test("shadowing a same-named base type does not create a domain cycle", () => {
  const result = generateJsonSchema(
    `
   CREATE TYPE public.choice AS ENUM ('allowed');
   CREATE DOMAIN literary.choice AS choice NOT NULL;
   CREATE DOMAIN public.quantity AS integer NOT NULL CHECK (VALUE>0);
   CREATE DOMAIN literary.quantity AS quantity CHECK (VALUE<3);
   SET search_path=literary,public;
   CREATE TABLE public.preferences(item choice,n quantity);`,
    { ...pg, mode: "insert" },
  );
  assert.deepEqual(result.diagnostics, []);
  const doc = result.schemas["public.preferences"];
  assert.deepEqual(doc.required, ["item", "n"]);
  const check = new Ajv({ strict: true }).compile(doc);
  assert.ok(check({ item: "allowed", n: 1 }));
  assert.ok(!check({ item: "other", n: 1 }));
  assert.ok(!check({ item: "allowed", n: 0 }));
  assert.ok(!check({ item: "allowed", n: 3 }));
});
