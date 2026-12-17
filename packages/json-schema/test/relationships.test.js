import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { generateJsonSchema } from "../dist/index.js";

for (const [draft, Validator] of [
  ["7", Ajv],
  ["2020-12", Ajv2020],
]) {
  const generate = (sql) =>
    generateJsonSchema(sql, {
      dialect: "postgresql",
      draft,
      relationships: "nested",
    });
  const compile = (schema) =>
    new Validator({ strict: true }).compile(JSON.parse(JSON.stringify(schema)));
  test(
    draft +
      " resolves escaped pointers across cycles but excludes unrelated definitions",
    () => {
      const { schemas, diagnostics } = generate(`
      CREATE TABLE "a~/%#雪" (id INT PRIMARY KEY, child_id INT);
      CREATE TABLE child (id INT PRIMARY KEY, parent_id INT REFERENCES "a~/%#雪"(id));
      ALTER TABLE "a~/%#雪" ADD FOREIGN KEY (child_id) REFERENCES child(id);
      CREATE TABLE unrelated (id INT PRIMARY KEY);
      CREATE TABLE sibling (first_id INT REFERENCES child(id), second_id INT REFERENCES child(id));
    `);
      assert.deepEqual(diagnostics, []);
      assert.deepEqual(
        Object.keys(
          schemas.sibling.$defs ?? schemas.sibling.definitions,
        ).sort(),
        ["a~/%#雪", "child"],
      );
      const accepts = compile(schemas.sibling);
      const row = { id: 3, parent_id: 1 };
      const nested = {
        first_id: 3,
        second_id: null,
        first: { ...row, parent: { id: 1, child_id: 3, child: row } },
        second: null,
      };
      assert.ok(accepts(nested));
      assert.ok(!accepts({ ...nested, second: 1 }));
      assert.ok(
        !accepts({
          ...nested,
          first: {
            ...row,
            parent: { id: 1, child_id: 3, child: { ...row, id: "bad" } },
          },
        }),
      );
    },
  );
  test(
    draft +
      " never resolves ambiguous foreign keys by declaration order or a flattened name",
    () => {
      for (const tables of [
        ["p", "q"],
        ["q", "p"],
      ]) {
        const { schemas, diagnostics, relationships } = generate(`
        CREATE TABLE p(id INT PRIMARY KEY);
        CREATE TABLE q(id INT PRIMARY KEY);
        CREATE TABLE "sales.users"(id INT PRIMARY KEY);
        CREATE TABLE overlay(owner_id INT, user_id INT REFERENCES sales.users(id),
          FOREIGN KEY (owner_id) REFERENCES ${tables[0]}(id),
          FOREIGN KEY (owner_id) REFERENCES ${tables[1]}(id));
        CREATE TABLE other(_id INT REFERENCES p(id));
      `);
        assert.equal(relationships.length, 4);
        assert.equal(diagnostics.length, 3);
        assert.ok(
          diagnostics.every(
            (d) =>
              d.code === "UNRESOLVED_RELATIONSHIP" && d.table === "overlay",
          ),
        );
        assert.deepEqual(Object.keys(schemas.overlay.properties), [
          "owner_id",
          "user_id",
        ]);
        assert.ok(compile(schemas.other)({ _id: 1, p: { id: 1 } }));
        assert.ok(!compile(schemas.other)({ _id: 1, "": { id: 1 } }));
      }
    },
  );
  test(
    draft +
      " allows omitted prototype-named joins, validates them when present and protects nested definitions",
    () => {
      const { schemas } = generate(`
      CREATE TABLE p(id INT PRIMARY KEY);
      CREATE TABLE special (
        id INT PRIMARY KEY, constructor_id INT REFERENCES p(id),
        __proto___id INT REFERENCES p(id), "toString_id" INT REFERENCES p(id),
        "hasOwnProperty_id" INT REFERENCES p(id)
      );
      CREATE TABLE x(special_id INT REFERENCES special(id));
    `);
      const accepts = compile(schemas.x);
      const flat = {
        id: 1,
        constructor_id: 1,
        __proto___id: 1,
        toString_id: 1,
        hasOwnProperty_id: 1,
      };
      assert.ok(accepts({ special_id: 1, special: flat }));
      for (const name of [
        "constructor",
        "__proto__",
        "toString",
        "hasOwnProperty",
      ]) {
        for (const value of [null, { id: 1 }])
          assert.ok(
            accepts({ special_id: 1, special: { ...flat, [name]: value } }),
          );
        assert.ok(
          !accepts({
            special_id: 1,
            special: { ...flat, [name]: { id: "bad" } },
          }),
        );
      }
    },
  );
}

test("large cycles fall back to bounded flat editions without affecting small cycles", () => {
  const ring = (n) =>
    Array.from(
      { length: n },
      (_, i) =>
        "CREATE TABLE t" +
        i +
        "(id int PRIMARY KEY,next_id int REFERENCES t" +
        ((i + 1) % n) +
        "(id));",
    ).join("\n");
  for (const [draft, Validator] of [
    ["7", Ajv],
    ["2020-12", Ajv2020],
  ]) {
    const options = { dialect: "postgresql", draft, relationships: "nested" };
    const { schemas, diagnostics, relationships } = generateJsonSchema(
      ring(500) +
        "CREATE TABLE small(id int PRIMARY KEY, parent_id int REFERENCES small(id))",
      options,
    );
    assert.equal(diagnostics.length, 500);
    assert.ok(diagnostics.every((d) => d.code === "RELATIONSHIP_LIMIT"));
    assert.equal(relationships.length, 501);
    const ajv = new Validator({ strict: true });
    const flat = ajv.compile(schemas.t0);
    assert.ok(flat({ id: 1, next_id: 2 }));
    assert.ok(!flat({ id: 1, next_id: 2, next: {} }));
    assert.ok(
      ajv.compile(schemas.small)({
        id: 3,
        parent_id: 3,
        parent: { id: 3, parent_id: 3 },
      }),
    );
    const boundary = generateJsonSchema(ring(128), options);
    assert.deepEqual(boundary.diagnostics, []);
    assert.ok(
      ajv.compile(boundary.schemas.t0)({
        id: 1,
        next_id: 2,
        next: { id: 2, next_id: 3 },
      }),
    );
  }
});
