import test from "node:test";
import assert from "node:assert/strict";
import {
  postgresTarget,
  discoverPostgresCatalog,
  postgresCatalogSQL,
  getFunctions,
  inferExpression,
  getExtensionTypes,
  getCollations,
  validateSchema,
} from "../dist/index.js";
const sample = {
  format: "postgres-catalog/v1",
  serverVersionNum: 180007,
  encoding: "UTF8",
  standardConformingStrings: true,
  databaseCollation: "C",
  searchPath: ["pg_catalog", "public"],
  collations: [
    {
      name: "Custom",
      schema: "public",
      encoding: "",
      visible: true,
      deterministic: false,
    },
  ],
  extensions: [
    {
      extension: "vector",
      version: "0.8",
      schema: "public",
      types: [
        { name: "vector", collatable: false },
        { name: "other", collatable: false },
      ],
      functions: [
        {
          name: "dims",
          parameters: ["vector"],
          returns: "integer",
          volatility: "immutable",
          minArgs: 1,
          maxArgs: 1,
          kind: "scalar",
          generated: "allowed",
        },
        {
          name: "many",
          parameters: ["text[]"],
          variadic: "text",
          returns: "text",
          minArgs: 0,
          maxArgs: null,
          kind: "scalar",
          generated: "disallowed",
          volatility: "stable",
        },
      ],
      operators: [
        {
          operator: "<->",
          left: "vector",
          right: "vector",
          result: "double precision",
          immutable: true,
        },
      ],
      casts: [
        {
          from: "vector",
          to: "real[]",
          context: "assignment",
          immutable: true,
        },
      ],
    },
  ],
};
test("catalog query works with parsed or textual JSON and propagates driver errors", async () => {
  for (const manifest of [sample, JSON.stringify(sample)])
    assert.deepEqual(
      await discoverPostgresCatalog({
        async query(q) {
          assert.equal(q, postgresCatalogSQL);
          return { rows: [{ manifest }] };
        },
      }),
      sample,
    );
  await assert.rejects(
    discoverPostgresCatalog({ query: async () => ({ rows: [] }) }),
    TypeError,
  );
  await assert.rejects(
    discoverPostgresCatalog({
      query: async () => {
        throw Error("connection failed");
      },
    }),
    /connection failed/,
  );
});
test("offline catalogs are isolated and retain known vector modifier limits", () => {
  const data = structuredClone(sample),
    t = postgresTarget(data);
  data.extensions[0].functions.length = 0;
  assert.equal(t.version, "18");
  assert.equal(getFunctions(t, "dims").length, 1);
  assert.equal(getFunctions(t, "vector_dims").length, 0);
  assert.equal(getExtensionTypes(t).length, 2);
  assert.equal(getCollations(t).length, 1);
  assert.equal(
    validateSchema(
      'create table t(a vector(4),b text collate public."Custom")',
      t,
    ).valid,
    true,
  );
  assert.throws(() => validateSchema("create table t(a vector(16001))", t));
  assert.equal(
    getExtensionTypes(postgresTarget({ ...sample, extensions: [] })).length,
    0,
  );
  assert.equal(getFunctions({ dialect: "postgresql" }, "dims").length, 0);
});
test("catalog reader rejects malformed or incompatible snapshots", () => {
  for (const change of [
    null,
    {},
    { ...sample, serverVersionNum: 170000 },
    { ...sample, collations: [{}] },
    { ...sample, extensions: [...sample.extensions, ...sample.extensions] },
  ])
    assert.throws(() => postgresTarget(change));
  for (const key of ["types", "functions", "operators", "casts"]) {
    const m = structuredClone(sample);
    m.extensions[0][key] = [{}];
    assert.throws(() => postgresTarget(m), TypeError);
  }
});
test("bundled vector casts cannot leak into an empty manifest", () => {
  const target = postgresTarget({ ...sample, extensions: [] });
  assert.equal(
    inferExpression("v::real[]", target, { columns: { v: "vector" } })
      .diagnostics[0].code,
    "INVALID_CAST",
  );
});

test("catalog domains and modifier rules are checked before import", () => {
  const make = (type) => ({
    ...sample,
    types: [{ name: "unit", schema: "public", collatable: false, ...type }],
  });
  for (const malformed of [
    { ...sample, types: {} },
    { ...sample, extensions: [null] },
    make({ domain: {} }),
    make({ modifiers: [{ min: 5, max: 2 }] }),
  ])
    assert.throws(() => postgresTarget(malformed), TypeError);
  const domain = {
    base: "integer",
    default: "1",
    declaration: "integer",
    notNull: true,
    checks: [{ name: "positive", expression: "VALUE>0", validated: true }],
  };
  assert.deepEqual(
    validateSchema("create table t(x unit)", postgresTarget(make({ domain })))
      .columns[0].domain,
    domain,
  );
  for (const [modifierInput, good, bad] of [
    ["varchartypmodin", "1", "0"],
    ["bpchartypmodin", "10", "10485761"],
    ["numerictypmodin", "10,-2", "1001"],
    ["bittypmodin", "12", "0"],
    ["varbittypmodin", "42", "83886081"],
  ]) {
    const target = postgresTarget(make({ modifierInput, hasModifiers: true }));
    assert.equal(
      validateSchema("create table t(x unit(" + good + "))", target).valid,
      true,
    );
    assert.throws(() =>
      validateSchema("create table t(x unit(" + bad + "))", target),
    );
  }
  const target = postgresTarget(
    make({
      hasModifiers: true,
      modifiers: [{ values: ["Point"] }, { min: 1, max: 100 }],
    }),
  );
  assert.equal(
    validateSchema("create table t(x unit(Point,99))", target).valid,
    true,
  );
  assert.throws(() =>
    validateSchema("create table t(x unit(Line,99))", target),
  );
  assert.equal(
    validateSchema(
      "create table t(x unit(1))",
      postgresTarget(make({ hasModifiers: true })),
    ).valid,
    null,
  );
});
test("PostGIS modifiers use the discovered extension and separate geometry from geography", () => {
  const target = postgresTarget({
    ...sample,
    extensions: [
      {
        extension: "postgis",
        schema: "public",
        version: "3.7",
        types: ["geometry", "geography"].map((name) => ({
          name,
          collatable: false,
          hasModifiers: true,
        })),
        functions: [],
        operators: [],
        casts: [],
      },
    ],
  });
  const inspect = (type) =>
    validateSchema("create table t(p " + type + ")", target);
  assert.equal(inspect("geometry(PointZM,3857)").valid, true);
  assert.equal(inspect("geography(Point,3857)").valid, false);
  assert.equal(inspect("geography(Point,4326)").valid, true);
  assert.equal(inspect("geography(Point,12345)").valid, null);
  assert.throws(() => inspect("geometry(Invalid,4326)"));
});
test("enum labels survive the manifest round trip and reject invalid defaults", () => {
  const type = {
    name: "workflow",
    schema: "public",
    kind: "e",
    labels: ["started", "done"],
    collatable: false,
  };
  const target = postgresTarget({ ...sample, types: [type] });
  assert.equal(
    validateSchema("CREATE TABLE t(s workflow DEFAULT 'done')", target).valid,
    true,
  );
  assert.equal(
    validateSchema("CREATE TABLE t(s workflow DEFAULT 'missing')", target)
      .valid,
    false,
  );
  assert.throws(
    () => postgresTarget({ ...sample, types: [{ ...type, labels: [1] }] }),
    /enum labels/,
  );
});
