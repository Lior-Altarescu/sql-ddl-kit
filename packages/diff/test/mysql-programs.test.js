import assert from "node:assert/strict";
import test from "node:test";
import {
  introspectMysqlCatalog,
  readMysqlContext,
  planMysqlPrograms,
  reviewMysqlCatalog,
  introspectSchema,
} from "../dist/index.js";
const t = { dialect: "mysql", version: "8.4" };
const schema = "app";
const programs = ["TRIGGER", "EVENT", "PROCEDURE", "FUNCTION"].map(
  (kind, i) => ({
    kind,
    program_name: "obj" + i,
    owner_name: "owner@localhost",
    relation_name: "docs",
    timing_name: "BEFORE",
    event_name: "INSERT",
    position_no: 1,
  }),
);
function query(list = programs, override = {}) {
  return async (sql) => {
    if (sql.startsWith("SELECT 'TRIGGER'")) return list;
    if (sql.startsWith("SELECT"))
      return [{ version: t.version, name: "docs", kind: "TRIGGER" }];
    if (sql.startsWith("SHOW CREATE TABLE"))
      return [{ Table: "docs", "Create Table": "CREATE TABLE docs(id INT)" }];
    const kind = sql.split(" ")[2];
    const name = list.find((p) => p.kind === kind).program_name;
    const label = kind[0] + kind.slice(1).toLowerCase();
    return [
      {
        [label]: name,
        [kind === "TRIGGER" ? "SQL Original Statement" : "Create " + label]:
          "CREATE DEFINER=`owner`@`localhost` " + kind + " `" + name + "` body",
        sql_mode: "",
        character_set_client: "utf8mb4",
        collation_connection: "a",
        "Database Collation": "b",
        time_zone: "SYSTEM",
        ...override,
      },
    ];
  };
}
const read = (q) => introspectMysqlCatalog(q, t, schema);
test("MySQL catalogs preserve unmanaged definitions and report changes for review", async () => {
  const a = await read(query());
  assert.equal(reviewMysqlCatalog(a, a, t).identical, true);
  const b = structuredClone(a);
  b.snapshot.sql = "CREATE TABLE docs(id INT, v INT);";
  b.programs[1].definer = "new@localhost";
  assert.throws(() => reviewMysqlCatalog(a, b, t), /header/);
  b.programs[1].create = b.programs[1].create.replace("`owner`", "`new`");
  const result = reviewMysqlCatalog(a, b, t);
  assert.deepEqual(result.programs.definerChanges, ["EVENT obj1"]);
  assert.deepEqual(result.programs.drops, ["DROP EVENT `obj1`"]);
  assert.equal(result.dependencies.length, 4);
  assert.equal(result.reviewOnly, true);
  assert.equal(planMysqlPrograms(a.programs, []).identical, true);
  assert.equal(planMysqlPrograms([], a.programs).creates.length, 4);
  assert.equal(
    planMysqlPrograms(a.programs, [], { dropMissing: true }).drops.length,
    4,
  );
  const empty = { snapshot: { ...a.snapshot, sql: "" }, programs: [] };
  assert.throws(() => reviewMysqlCatalog(a, empty, t), /unmanaged triggers/);
  assert.equal(
    reviewMysqlCatalog(a, empty, t, { dropMissing: true }).programs.drops
      .length,
    4,
  );
  b.snapshot.schema = "other";
  assert.throws(() => reviewMysqlCatalog(a, b, t), /schemas/);
});
test("MySQL trigger groups preserve order and require complete replacements", async () => {
  const [a] = (await read(query())).programs;
  const b = {
    ...a,
    name: "objB",
    create: a.create.replace("obj0", "objB"),
    trigger: { ...a.trigger, order: 2 },
  };
  const c = { ...a, sqlMode: "ANSI" };
  assert.throws(() => planMysqlPrograms([a, b], [c]), /Incomplete/);
  const plan = planMysqlPrograms([a, b], [b, c]);
  assert.deepEqual(plan.creates, [c, b]);
  for (const invalid of [
    [a, a],
    [a, { ...b, trigger: a.trigger }],
    [{ ...a, trigger: null }],
    [{ ...a, kind: "DELETE" }],
    [{ ...a, create: "DROP" }],
    [{ ...a, name: "other" }],
    [{ ...a, create: a.create.replace("TRIGGER", "EVENT") }],
    [{ ...a, trigger: { ...a.trigger, order: 0 } }],
  ])
    assert.throws(() => planMysqlPrograms([], invalid));
});
test("catalog reads reject hidden or unstable MySQL definitions", async () => {
  await assert.rejects(
    introspectSchema(query(), t, schema),
    /Unsupported catalog/,
  );
  await assert.rejects(read(query([])), /Unsupported catalog/);
  await assert.rejects(read(query([{ kind: "OTHER" }])), /Unknown/);
  await assert.rejects(
    read(query(programs, { Trigger: "unexpected" })),
    /Unexpected/,
  );
  await assert.rejects(
    read(query(programs, { "Create Procedure": null })),
    /Missing/,
  );
  let n = 0;
  await assert.rejects(
    read(async (sql) => query(programs, { sql_mode: String(n++) })(sql)),
    /changed during/,
  );
});

test("read database and session defaults separately from per-charset metadata", async () => {
  const row = {
    server_version: t.version,
    db_name: "app",
    sql_mode: "",
    connection_charset: "utf8mb4",
    connection_collation: "utf8mb4_bin",
    db_charset: "utf8mb4",
    db_collation: "utf8mb4_unicode_ci",
    engine: "InnoDB",
    utf8mb4_default: "utf8mb4_0900_ai_ci",
    show_generated_pk: 1,
  };
  const { target, options } = await readMysqlContext(
    async (sql) =>
      sql.includes("CHARACTER_SETS")
        ? [{ charset_name: "latin1", default_collation: "latin1_swedish_ci" }]
        : [row],
    t,
  );
  assert.equal(target.connectionCollation, "utf8mb4_bin");
  assert.equal(options.mysqlTableDefaults.collation, "utf8mb4_unicode_ci");
  assert.equal(
    options.mysqlCharsetDefaultCollations.utf8mb4,
    "utf8mb4_0900_ai_ci",
  );
  assert.equal(
    options.mysqlCharsetDefaultCollations.latin1,
    "latin1_swedish_ci",
  );
  await assert.rejects(
    readMysqlContext(async () => [], t),
    /matching/,
  );
  await assert.rejects(
    readMysqlContext(async () => [{ ...row, show_generated_pk: 0 }], t),
    /hidden/,
  );
});
