import assert from "node:assert/strict";
import test from "node:test";
import {
  introspectPostgresCatalog,
  reviewPostgresCatalog,
  diffSchemas,
} from "../dist/index.js";

const target = { dialect: "postgresql", version: "18" };
const schema = "test'schema";
const row = { version: "18", name: null, object_path: null };
const object = (kind, path, definition = "{}") => ({
  kind,
  object_path: JSON.stringify(path),
  definition,
});
const namespace = object("schema", [schema]);
const capture = (...data) =>
  introspectPostgresCatalog(
    async (sql) => {
      assert.ok(!sql.includes(schema));
      assert.doesNotMatch(sql, /last_value|setval/i);
      return [row, namespace, ...data];
    },
    target,
    schema,
  );

test("PostgreSQL metadata comparison keeps roles, overloads and trigger scopes distinct", async () => {
  const fn = object("function", ["f", "(integer)"]);
  const a = await capture(fn, object("trigger", ["t", "audit"]));
  const b = await capture(
    object("function", ["f", "(text)"]),
    object("trigger", ["t", "audit"], '{"enabled":"D"}'),
  );
  assert.ok(
    reviewPostgresCatalog(a, JSON.parse(JSON.stringify(a)), target).identical,
  );
  const review = reviewPostgresCatalog(a, b, target);
  assert.ok(review.reviewOnly && !review.identical);
  assert.deepEqual(review.changes.map((c) => c.kind).sort(), [
    "add",
    "alter",
    "drop",
  ]);
  assert.throws(
    () =>
      reviewPostgresCatalog(
        a,
        { ...b, snapshot: { ...b.snapshot, schema: "other" } },
        target,
      ),
    /must match/,
  );
  assert.throws(
    () => reviewPostgresCatalog(a, b, { ...target, version: "19" }),
    /mismatch/,
  );
  await assert.rejects(capture(fn, fn), /Duplicate/);
  await assert.rejects(capture(object("function", [])), /Malformed/);
  await assert.rejects(capture(object("invalid", ["f"])), /Malformed/);
  await assert.rejects(capture(object("schema", {})), /Malformed/);
  await assert.rejects(
    introspectPostgresCatalog(async () => [row], target, schema),
    /Missing/,
  );
  await assert.rejects(
    introspectPostgresCatalog(async () => [], { dialect: "mysql" }, schema),
    /PostgreSQL/,
  );
});

test("Catalog index comparison preserves expressions, includes, predicates and non-default null ordering", () => {
  const table =
    "CREATE TABLE t(v varchar(20),label text,n int,payload jsonb); ";
  const compare = (a, b) =>
    diffSchemas(
      {
        format: "sql-ddl-kit-diff/v1",
        ...target,
        schema: "public",
        sql: table + "CREATE INDEX ix ON t" + a + ";",
      },
      table + "CREATE INDEX ix ON t" + b + ";",
      target,
    );
  const raw =
    "(lower(v), (coalesce(label,'')),(payload->>'key'), n DESC NULLS FIRST) INCLUDE(label) WHERE label <> '' AND v IN ('a','b')";
  const stored =
    "(lower(v::text), (coalesce(label,''::text)),(payload->>'key'::text), n DESC) INCLUDE(label) WHERE label <> ''::text AND v::text = ANY(ARRAY['a'::varchar,'b'::varchar]::text[])";
  assert.ok(compare(stored, raw).identical);
  for (const next of [
    raw.replace("FIRST", "LAST"),
    raw.replace("INCLUDE(label)", "INCLUDE(v)"),
    raw.replace("key", "id"),
    raw.replace("lower", "upper"),
    raw.replace("'a'", "'c'"),
  ])
    assert.ok(!compare(stored, next).identical);
  for (const expr of [
    "(n) WHERE TRUE",
    "(random())",
    "(abs(n))",
    "(lower('x'))",
    "(n) WHERE n IS NULL",
    "(n) WHERE n=1 OR n=2",
  ])
    assert.ok(compare(expr, expr).identical);
});
