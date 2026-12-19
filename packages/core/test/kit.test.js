import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, DDLKit, validateSchema } from "sql-ddl-kit";

test("DDLKit copies config, preserves source and protects models", () => {
  const config = {
    dialect: "mysql",
    version: "9.7",
    sqlMode: ["STRICT_TRANS_TABLES"],
  };
  const sql = "CREATE TABLE docs(id INT PRIMARY KEY);";
  const kit = new DDLKit(config);
  config.sqlMode.length = 0;
  assert.deepEqual(kit.config.sqlMode, ["STRICT_TRANS_TABLES"]);
  assert.throws(() => kit.config.sqlMode.push("ANSI"));
  assert.throws(() => {
    kit.config = config;
  });
  const model = kit.buildSchema(sql);
  assert.throws(() => model.tables.pop());
  assert.deepEqual(kit.validate(model), validateSchema(sql, kit.config));
  assert.deepEqual(kit.validate(sql), kit.validate(model));
  assert.equal(
    kit.buildSchema(kit.generate(kit.parse(sql))).tables[0].name[0],
    "docs",
  );
  const enhanced = kit.use({
    name: "info",
    install: (ctx) => ({
      inspect: (input) => [ctx.source(ctx.schema(input)), ctx.config],
    }),
  });
  assert.deepEqual(enhanced.inspect(model), [sql, kit.config]);
  assert.throws(() => new DDLKit(config).validate(model), /this DDLKit/);
  assert.throws(
    () => new DDLKit({ dialect: "postgresql", version: "9.7" }),
    /Unsupported/,
  );
});
test("plugins are local and collisions do not partially install methods", () => {
  const kit = new DDLKit({ dialect: "postgresql" });
  const plugin = { name: "example", install: () => ({ ping: () => 1 }) };
  for (const methods of [
    {},
    { ping: () => 1, parse: () => 1 },
    { then: () => 1 },
    { ping: 1 },
  ])
    assert.throws(
      () => kit.use({ ...plugin, install: () => methods }),
      /new functions/,
    );
  assert.equal(kit.use(plugin).ping(), 1);
  assert.throws(() => kit.use(plugin), /duplicate/);
  assert.equal(new DDLKit(kit.config).ping, undefined);
});

test("schema adapters preserve effective PostgreSQL rows without copying unique indexes or identities", () => {
  const kit = new DDLKit({ dialect: "postgresql" })
    .use({
      name: "decline",
      prepareSchema() {
        return undefined;
      },
      install: () => ({ declined: () => true }),
    })
    .use({
      name: "inheritance",
      install: () => ({ testAdapter: () => true }),
      prepareSchema(sql, config) {
        const schema = buildSchema(sql, config);
        return {
          ...schema,
          objects: [
            {
              object: "inheritance",
              table: ["c"],
              name: ["p"],
              sql: "INHERITS (p)",
            },
          ],
        };
      },
    });
  const model = kit.buildSchema(
    "CREATE TABLE p(id int PRIMARY KEY, i int GENERATED ALWAYS AS IDENTITY, v int UNIQUE, flag int NOT NULL, CHECK(v>0)); CREATE TABLE c(title text);",
  );
  const child = model.getTable("c");
  assert.deepEqual(
    child.columns.map((c) => c.name),
    ["id", "i", "v", "flag", "title"],
  );
  assert.deepEqual(
    child.columns.map((c) => c.constraints.map((k) => k.kind)),
    [["NotNull"], ["NotNull"], [], ["NotNull"], []],
  );
  assert.equal(child.constraints.length, 1);
  assert.ok(model.dependencyGraph.column("c", "v"));
  assert.equal(model.getTable("missing"), undefined);
  assert.equal(model.getTable("p"), model.tables[0]);
  const result = kit.validate(model);
  assert.equal(result.complete, false);
  assert.equal(result.valid, null);
  assert.deepEqual(result.unvalidatedObjects, ["inheritance"]);
  const row = kit
    .buildSchema(
      "CREATE TABLE p(id int NOT NULL, t int DEFAULT 1 CHECK(t>0), PRIMARY KEY(id));CREATE TABLE c(s text);",
    )
    .getTable("c");
  assert.deepEqual(
    row.columns[0].constraints.map((c) => c.kind),
    ["NotNull"],
  );
  assert.deepEqual(
    row.columns[1].constraints.map((c) => c.kind),
    ["Default", "Check"],
  );
  assert.throws(() => kit.buildSchema("CREATE TABLE c(id int)"), /parent/);
  assert.throws(
    () => kit.buildSchema("CREATE TABLE p(id int);CREATE TABLE c(id int)"),
    /parent/,
  );
});

test("schema adapters can supply ordinary tables without extra objects", () => {
  const kit = new DDLKit({ dialect: "mysql" }).use({
    name: "simple",
    prepareSchema: buildSchema,
    install: () => ({ simple: () => 1 }),
  });
  assert.equal(kit.validate("CREATE TABLE t(id int)").valid, true);
});

test("malformed hooks and reentrant registration leave the instance usable", () => {
  const kit = new DDLKit({ dialect: "mysql" });
  const plugin = { name: "test", install: () => ({ ping: () => true }) };
  for (const invalid of [
    null,
    { ...plugin, name: "  " },
    { ...plugin, name: 1 },
    { ...plugin, install: null },
    { ...plugin, prepareSchema: 1 },
    { ...plugin, install: () => null },
    { ...plugin, install: () => [() => true] },
    { ...plugin, install: () => ({ " ": () => true }) },
    { ...plugin, install: () => kit.use(plugin) },
    {
      ...plugin,
      get prepareSchema() {
        throw new TypeError("bad hook");
      },
    },
  ]) {
    assert.throws(() => kit.use(invalid), TypeError);
    assert.equal(kit.ping, undefined);
  }
  assert.equal(kit.use(plugin).ping(), true);
  assert.equal(kit.validate("CREATE TABLE t(id int)").valid, true);
});

test("adapters cannot poison source tracking or return mutable rows", () => {
  const sql = "CREATE TABLE t(id int)";
  const config = { dialect: "postgresql" };
  const model = Object.freeze(buildSchema(sql, config));
  let result;
  const kit = new DDLKit(config).use({
    name: "cached",
    prepareSchema: () => result,
    install: (ctx) => ({ source: ctx.source }),
  });
  for (result of [null, {}, { getTable() {} }, { ...model, tables: null }])
    assert.throws(() => kit.buildSchema(sql), /prepareSchema/);
  result = model;
  assert.equal(kit.buildSchema(sql), model);
  assert.throws(() => model.tables[0].columns.pop(), TypeError);
  assert.equal(kit.buildSchema(sql), model);
  assert.throws(
    () => kit.buildSchema("CREATE TABLE unrelated(id int)"),
    /different SQL/,
  );
  assert.equal(kit.source(model), sql);
  const other = new DDLKit({ dialect: "mysql" }).use({
    name: "shared-cache",
    prepareSchema: () => model,
    install: (ctx) => ({ source: ctx.source }),
  });
  assert.throws(() => other.buildSchema(sql), /this DDLKit/);
  assert.throws(() => kit.buildSchema(model), /SQL text/);
  assert.throws(() => kit.validate({ ...model }), /this DDLKit/);
});
