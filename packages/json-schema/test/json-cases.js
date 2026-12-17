import { generateJsonSchema } from "../dist/index.js";
import assert from "node:assert/strict";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";

export const editions = [
  {
    "a.b": { 嵌套: { "space key": "café" } },
    items: [{ sku: "ABC" }],
    ["__proto__"]: { constructor: "safe" },
  },
  { "a.b": { 嵌套: { "space key": "😎" } }, items: [] },
  { "a.b": { 嵌套: { "space key": null } }, items: [{ sku: null }] },
  { "a.b": 17, items: "wrong kind" },
  { items: [{ sku: "a/b~c" }], ["__proto__"]: { constructor: "null" } },
  {},
  [],
  false,
  42,
  "a scalar",
  null,
];
export function jsonTable(pg) {
  const field = pg ? "doc jsonb" : "doc json";
  const access = pg
    ? [
        "doc -> 'a.b' -> '嵌套' ->> 'space key'",
        "doc -> 'items' -> 0 ->> 'sku'",
        "doc #>> '{__proto__,constructor}'",
      ]
    : [
        `doc ->> '$."a.b"."嵌套"."space key"'`,
        "doc ->> '$.items[0].sku'",
        "doc ->> '$.__proto__.constructor'",
      ];
  return `CREATE TABLE edge_json (id INT PRIMARY KEY,${field} NOT NULL,${access.map((expr, i) => "v" + i + " VARCHAR(100) GENERATED ALWAYS AS (" + expr + ") STORED").join(",")})`;
}
export function validateRows(ddl, target, rows) {
  for (const [draft, AjvClass] of [
    ["7", Ajv],
    ["2020-12", Ajv2020],
  ]) {
    const ajv = new AjvClass({ strict: true, allErrors: true });
    for (const mode of ["select", "insert", "update"]) {
      const out = generateJsonSchema(ddl, {
        ...target,
        mode,
        draft,
        jsonColumns: "inferred",
      });
      const schema = JSON.parse(JSON.stringify(out.schemas.edge_json));
      const shape = schema.properties.doc.anyOf[0].properties;
      assert.ok(Object.hasOwn(shape, "__proto__"));
      assert.ok(
        Object.hasOwn(
          shape["a.b"].anyOf[0].properties["嵌套"].anyOf[0].properties,
          "space key",
        ),
      );
      assert.deepEqual(shape.items, {});
      const validate = ajv.compile(schema);
      for (const row of rows) {
        const payload =
          mode === "select"
            ? row
            : mode === "insert"
              ? { id: row.id, doc: row.doc }
              : { doc: row.doc };
        assert.ok(validate(payload), JSON.stringify(validate.errors));
        assert.ok(!validate({ ...payload, unexpected: 1 }));
      }
    }
  }
}
export function liveJson(target, run) {
  const pg = target.dialect === "postgresql";
  const ddl = jsonTable(pg);
  run(ddl + ";");
  const values = editions
    .map(
      (doc, id) =>
        "(" + id + ",'" + JSON.stringify(doc).replaceAll("'", "''") + "')",
    )
    .join(",");
  const select = pg
    ? "SELECT row_to_json(t) FROM edge_json t ORDER BY id"
    : "SELECT JSON_OBJECT('id',id,'doc',doc,'v0',v0,'v1',v1,'v2',v2) FROM edge_json ORDER BY id";
  const rows = run(
    "INSERT INTO edge_json(id,doc) VALUES " + values + ";" + select + ";",
  )
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    rows.map((r) => r.doc),
    editions,
  );
  assert.deepEqual(
    [rows[0].v0, rows[0].v1, rows[0].v2],
    ["café", "ABC", "safe"],
  );
  assert.equal(rows[1].v0, "😎");
  assert.equal(rows[2].v0, pg ? null : "null");
  assert.equal(rows[3].v0, null);
  validateRows(ddl, target, rows);
  run("DROP TABLE edge_json;");
  console.log(
    target.dialect,
    target.version,
    rows.length,
    "adversarial JSON roundtrips passed for both drafts and all modes",
  );
}
