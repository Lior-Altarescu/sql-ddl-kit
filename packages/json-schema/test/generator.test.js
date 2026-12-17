import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import formats from "ajv-formats";
import { buildSchema } from "sql-ddl-kit";
import { generateJsonSchema as generate, fromSchema } from "../dist/index.js";
const pg = { dialect: "postgresql" },
  my = { dialect: "mysql" };
function compile(schema) {
  const Validator = schema.$schema.includes("07") ? Ajv : Ajv2020;
  const ajv = formats(new Validator({ allErrors: true, strict: true }));
  const json = JSON.parse(JSON.stringify(schema));
  assert.ok(ajv.validateSchema(json));
  return ajv.compile(json);
}
test("migrations, enum defaults, arrays, nullable boundaries and write policies", () => {
  const sql =
    "CREATE TYPE status AS ENUM ('draft','live'); CREATE TABLE posts (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, title varchar(120) NOT NULL, state status NOT NULL DEFAULT 'draft', tags text[] NOT NULL, metadata jsonb); ALTER TABLE posts ADD COLUMN rating int CHECK (rating BETWEEN 1 AND 5);";
  const db = buildSchema(sql, pg);
  for (const draft of ["7", "2020-12"]) {
    const {
      schemas: { posts },
      diagnostics,
    } = fromSchema(db, { ...pg, draft, mode: "insert" });
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(posts.required, ["title", "tags"]);
    assert.equal(posts.properties.state.default, "draft");
    const insert = compile(posts),
      minimal = { title: "Hello", tags: ["sql", null] };
    assert.ok(insert(minimal));
    assert.ok(insert({ ...minimal, rating: null }));
    for (const bad of [
      { id: "9" },
      { state: "deleted" },
      { rating: 6 },
      { tags: [3] },
      { title: null },
      { title: "a".repeat(121) },
    ])
      assert.equal(insert({ ...minimal, ...bad }), false);
    const update = compile(
      fromSchema(db, { ...pg, draft, mode: "update" }).schemas.posts,
    );
    assert.ok(update({ rating: 1 }));
    assert.ok(!update({}));
    assert.ok(!update({ id: "3" }));
    const row = compile(fromSchema(db, { ...pg, draft }).schemas.posts);
    assert.ok(
      row({ ...minimal, id: "9", metadata: null, state: "draft", rating: 5 }),
    );
    assert.ok(!row(minimal));
  }
});
test("document insert, generated, identity and key policy", () => {
  const sql =
    "CREATE TABLE editions (id INT AUTO_INCREMENT PRIMARY KEY, metadata JSON NOT NULL, edition_code CHAR(64) GENERATED ALWAYS AS (SHA2(LOWER(metadata ->> '$.path'), 256)) VIRTUAL, INDEX idx_edition_code(edition_code))";
  const row = generate(sql, my).schemas.editions;
  assert.equal(row.properties.edition_code.readOnly, true);
  assert.ok(compile(row)({ id: 2, metadata: {}, edition_code: null }));
  const create = compile(
    generate(sql, { ...my, mode: "insert" }).schemas.editions,
  );
  assert.ok(create({ metadata: { path: "A/B" } }));
  assert.ok(!create({}));
  assert.ok(!create({ metadata: {}, edition_code: null }));
  assert.ok(
    compile(
      generate(sql, { ...my, mode: "insert", includeIdentity: true }).schemas
        .editions,
    )({ id: 1, metadata: [] }),
  );
  const t = generate("create table t(id int, k int, primary key(id,k))", {
    ...my,
    mode: "update",
  }).schemas.t;
  assert.deepEqual(Object.keys(t.properties), []);
  assert.ok(!compile(t)({}));
});
test("inferred hints are nonbinding, respect JSON paths and avoid object prototype pollution", () => {
  const s = generate(
    "create table t (j jsonb not null, a text generated always as (j->'contact'->>'email') stored, b text generated always as (j->'contact'->>'name') stored)",
    { ...pg, jsonColumns: "inferred" },
  );
  assert.deepEqual(
    Object.keys(
      s.schemas.t.properties.j.anyOf[0].properties.contact.anyOf[0].properties,
    ).sort(),
    ["email", "name"],
  );
  const hinted = compile(s.schemas.t);
  for (const j of [
    2,
    null,
    {},
    { contact: "phone" },
    { contact: { email: 3 } },
  ])
    assert.ok(hinted({ j, a: null, b: null }));
  const x = generate(
    "create table t(j json not null,z json,y text as (j->>'$.__proto__.name'), w text as (j->>'$[0].foo'))",
    { ...my, jsonColumns: "inferred" },
  ).schemas.t;
  assert.ok(Object.hasOwn(x.properties.j.anyOf[0].properties, "__proto__"));
  assert.equal(x.properties.z, true);
  assert.equal({}.name, undefined);
  assert.equal(x.properties.j.anyOf[0].properties.foo, undefined);
  const db = generate("create table t (j json not null)", {
    ...my,
    jsonColumns: "explicit",
    overrides: {
      "t.j": {
        type: "object",
        properties: { x: { type: "number" } },
        required: ["x"],
      },
    },
  });
  assert.ok(!compile(db.schemas.t)({ j: {} }));
  assert.throws(
    () =>
      generate("create table t(j json)", { ...my, jsonColumns: "explicit" }),
    /Missing JSON/,
  );
});
test("cycles, separate roots, composite foreign keys and escaped references", () => {
  for (const draft of ["7", "2020-12"]) {
    const sql =
      'create table "a~/b"(id int primary key, parent_id int references "a~/b"(id)); create table x(k int references "a~/b"(id));create table unrelated(id int)';
    const result = generate(sql, { ...pg, draft, relationships: "nested" });
    const t = result.schemas["a~/b"];
    const v = compile(t);
    assert.ok(v({ id: 1, parent_id: 2, parent: { id: 2, parent_id: null } }));
    assert.ok(
      !v({ id: 1, parent_id: 2, parent: { id: "bad", parent_id: null } }),
    );
    assert.ok(compile(result.schemas.x)({ k: 1, "a~/b": null }));
    assert.equal(result.relationships.length, 2);
    assert.ok(!JSON.stringify(t).includes("unrelated"));
  }
  const c = generate(
    "create table p(a int,b int, primary key(a,b));create table c(a int,b int,foreign key(a,b) references p(a,b))",
    { ...pg, relationships: "nested" },
  );
  assert.ok(compile(c.schemas.c)({ a: 1, b: 2, p: { a: 1, b: 2 } }));
  const out = generate(
    "create table t(id int primary key, parent int, parent_id int references t(id))",
    { ...pg, relationships: "nested" },
  );
  assert.equal(out.diagnostics[0].code, "UNRESOLVED_RELATIONSHIP");
  assert.throws(
    () => generate("", { ...pg, relationships: "nested", mode: "insert" }),
    /select/,
  );
});
test("literal and expression defaults, incomplete checks and malformed options", () => {
  const res = generate(
    "create table t (i int default -3, f boolean default true, n text default null, d numeric(5,2) default 1.75, a text default 'it''s', b timestamp default now(), k jsonb default '[]', r real default 1.25, check(i>r))",
    pg,
  );
  const t = res.schemas.t.properties;
  assert.deepEqual(
    [
      t.i.default,
      t.f.default,
      t.n.default,
      t.d.default,
      t.a.default,
      t.r.default,
    ],
    [-3, true, null, "1.75", "it's", 1.25],
  );
  assert.equal(
    res.diagnostics.filter((d) => d.code === "DYNAMIC_DEFAULT").length,
    2,
  );
  assert.ok(res.diagnostics.some((d) => d.code === "UNREPRESENTABLE_CHECK"));
  const ddl =
    "create table t(i int); alter table t add constraint ck check (i>0) not valid";
  assert.ok(
    generate(ddl, pg).diagnostics.some((d) => d.code === "NOT_VALID_CHECK"),
  );
  assert.equal(
    generate(ddl, { ...pg, mode: "insert" }).schemas.t.properties.i
      .exclusiveMinimum,
    0,
  );
  for (const opt of [
    { mode: "typo" },
    { draft: "oops" },
    { jsonColumns: "wrong" },
  ])
    assert.throws(() => generate("", { ...my, ...opt }), TypeError);
  const db = buildSchema("create table t(i int)", pg);
  assert.throws(
    () => fromSchema({ ...db, tables: [...db.tables, ...db.tables] }, pg),
    /Ambiguous/,
  );
});
test("JSON-producing generated columns stay read-only; metadata is separate", () => {
  const r = generate(
    "create table t(id serial, j json, x json as (j), unique(id));create index ix on t(id)",
    my,
  );
  assert.equal(r.schemas.t.properties.x.readOnly, true);
  assert.ok(compile(r.schemas.t)({ id: "1", j: {}, x: {} }));
  assert.equal(r.indexes[0].name[0], "ix");
  assert.equal(r.keys.t[0].kind, "Unique");
  assert.ok(
    !Object.hasOwn(
      generate("create table t(id serial, x int)", { ...my, mode: "insert" })
        .schemas.t.properties,
      "id",
    ),
  );
});
test("default annotations use the configured JSON representation", () => {
  const sql =
    "create table t (f boolean default false, i int default '2', b tinyint(1) default 1, n bigint default 9007199254740993, x varchar(3) default true, j json default (json_array()))";
  const t = generate(sql, my).schemas.t.properties;
  assert.deepEqual(
    [t.f.default, t.i.default, t.n.default, t.x.default],
    [0, 2, "9007199254740993", undefined],
  );
  const configured = generate(sql, {
    ...my,
    serialization: { tinyint1: "boolean" },
  });
  assert.equal(configured.schemas.t.properties.b.default, true);
  assert.throws(
    () => generate("", { ...pg, relationships: "invalid" }),
    /Unsupported/,
  );
});
