import { test } from "node:test";
import assert from "node:assert/strict";
import { readSnapshot, introspectSchema } from "../dist/introspect.js";

const pg = { dialect: "postgresql", version: "19" };
const mysql = { dialect: "mysql", version: "26.10" };
const schema = "app";
const format = "sql-ddl-kit-diff/v1";
const snapshot = (sql) => readSnapshot({ format, ...pg, schema, sql }, pg);

test("portable schema projection checks version, dialect, scope and DDL", () => {
  const sql = snapshot(
    "CREATE TABLE app.owners(id INT PRIMARY KEY);CREATE TABLE docs(pid INT REFERENCES app.owners(id));CREATE INDEX ix ON app.docs(pid);",
  );
  assert.doesNotMatch(sql, /app/);
  assert.equal(snapshot(sql), sql);
  assert.throws(() => snapshot("CREATE TABLE other.t(id INT)"), /Cross-schema/);
  assert.throws(
    () => snapshot("CREATE TABLE t(id INT REFERENCES missing(id))"),
    /Missing foreign/,
  );
  for (const stmt of [
    "DROP TABLE t",
    "CREATE TEMPORARY TABLE t(x int)",
    "CREATE TABLE t PARTITION OF base DEFAULT",
  ])
    assert.throws(() => snapshot(stmt), /permanent/);
  assert.throws(
    () => snapshot("CREATE TABLE IF NOT EXISTS t(id INT)"),
    /Conditional/,
  );
  const s = { format, ...pg, schema, sql };
  for (const bad of [
    null,
    {},
    { ...s, sql: 3 },
    { ...s, version: "18" },
    { ...s, dialect: "mysql" },
  ])
    assert.throws(() => readSnapshot(bad, pg), /Unsupported snapshot/);
  assert.throws(
    () => readSnapshot(s, { dialect: "postgresql" }),
    /Unsupported snapshot/,
  );
  for (const schema of ["", null, "a\0b", "\ud800"])
    assert.throws(() => readSnapshot({ ...s, schema }, pg), /non-empty/);
});
test("PostgreSQL introspection uses a single catalog snapshot and validates inventory", async () => {
  const ddl = "CREATE TABLE docs(id int);CREATE INDEX ix ON app.docs(id);";
  const run = (rows) => introspectSchema(async () => rows, pg, schema);
  const row = { version: pg.version, name: "docs", ddl };
  const captured = await run([row]);
  assert.equal(
    readSnapshot(JSON.parse(JSON.stringify(captured)), pg),
    captured.sql,
  );
  assert.equal((await run([{ ...row, name: null, ddl: null }])).sql, "");
  await assert.rejects(run([]), /inaccessible/);
  await assert.rejects(run([{ ...row, version: "18" }]), /server version/);
  await assert.rejects(run([{ ...row, name: null }, row]), /non-empty/);
  for (const value of [null, " "])
    await assert.rejects(run([{ ...row, ddl: value }]), /Unsupported catalog/);
  for (const value of [
    ";",
    "DROP TABLE docs",
    "CREATE TABLE other(id int)",
    "CREATE TABLE app.docs(id int)",
    ddl + " DROP TABLE docs",
  ])
    await assert.rejects(run([{ ...row, ddl: value }]), /Unexpected table/);
  await assert.rejects(
    introspectSchema(async () => [], { dialect: "mysql" }, schema),
    /Explicit/,
  );
  const injection = "' OR TRUE --";
  await introspectSchema(
    async (query) => {
      assert.ok(!query.includes(injection));
      return [{ ...row, name: null }];
    },
    pg,
    injection,
  );
});
test("MySQL SHOW CREATE quoting, special indexes, stable counter and consistent inventory", async () => {
  const requests = [];
  const table = "a`b";
  const schema = "odd`db";
  let counter = 0;
  const capture = () =>
    introspectSchema(
      async (sql) => {
        requests.push(sql);
        if (sql.startsWith("SELECT"))
          return [{ version: mysql.version, kind: "BASE TABLE", name: table }];
        assert.equal(sql, "SHOW CREATE TABLE `odd``db`.`a``b`");
        return [
          {
            Table: table,
            "Create Table":
              "CREATE TABLE `a``b`(id int AUTO_INCREMENT PRIMARY KEY, v text, p point NOT NULL, FULLTEXT KEY ft(v), SPATIAL KEY geo(p)) ENGINE=InnoDB AUTO_INCREMENT=" +
              ++counter,
          },
        ];
      },
      mysql,
      schema,
    );
  const s = await capture();
  assert.equal(requests.length, 4);
  assert.match(s.sql, /CREATE FULLTEXT INDEX/);
  assert.match(s.sql, /CREATE SPATIAL INDEX/);
  assert.doesNotMatch(s.sql, /AUTO_INCREMENT=/);
  assert.equal(readSnapshot(s, mysql), s.sql);
});
test("MySQL rejects inconsistent SHOW CREATE, missing data, and unsupported objects", async () => {
  const row = { version: mysql.version, kind: "BASE TABLE", name: "docs" };
  const run = (show) =>
    introspectSchema(
      async (sql) => (sql.startsWith("SELECT") ? [row] : show()),
      mysql,
      schema,
    );
  for (const response of [[], [{}], [{ Table: "docs" }]])
    await assert.rejects(
      run(() => response),
      /Incomplete/,
    );
  await assert.rejects(
    introspectSchema(async () => [{ ...row, kind: "VIEW" }], mysql, schema),
    /Unsupported catalog/,
  );
  const make = (sql) => [{ Table: "docs", "Create Table": sql }];
  await assert.rejects(
    run(() => make("CREATE TABLE docs(x TEXT, FULLTEXT INDEX f(x))")),
    /Unsupported MySQL/,
  );
  for (const invalid of [
    "CREATE TABLE docs(x TEXT, FULLTEXT KEY ft",
    "CREATE TABLE docs(x TEXT, FULLTEXT KEY ft(x",
  ]) {
    await assert.rejects(
      run(() => make(invalid)),
      /MySQL index keys/,
    );
  }
  let index = 0;
  await assert.rejects(
    run(() => make("CREATE TABLE docs(x" + ++index + " INT)")),
    /changed during/,
  );
});

test("partitions and simple views resolve in dependency order without renaming special identifiers", async () => {
  const parent =
    "CREATE TABLE app.zgroup (id INT, label TEXT) PARTITION BY RANGE(id);";
  const child =
    "CREATE TABLE app.achild PARTITION OF app.zgroup FOR VALUES FROM (0) TO (10);";
  const view =
    "CREATE VIEW app.labels AS SELECT app.achild.id, achild.label FROM app.achild WHERE app.achild.id>0;";
  const sql = snapshot(view + child + parent);
  assert.equal(sql, snapshot(sql));
  assert.ok(sql.indexOf('"zgroup"') < sql.indexOf('"achild"'));
  assert.match(sql, /SELECT "id", "label" FROM "achild" WHERE "id" > 0/);
  assert.throws(() => snapshot(parent + parent), /Duplicate/);
  assert.throws(
    () => snapshot(parent + "CREATE VIEW v AS SELECT other.id FROM zgroup;"),
    /reference/,
  );
  assert.throws(
    () => snapshot("CREATE VIEW v AS SELECT id FROM missing"),
    /Missing/,
  );
  assert.throws(
    () =>
      snapshot(
        "CREATE VIEW a AS SELECT id FROM b; CREATE VIEW b AS SELECT id FROM a;",
      ),
    /Cyclic/,
  );
  assert.throws(
    () => snapshot("CREATE VIEW a AS SELECT id FROM other.a;"),
    /Cross-schema/,
  );
  assert.throws(
    () => snapshot("CREATE OR REPLACE VIEW a AS SELECT id FROM t;"),
    /permanent/,
  );
  assert.throws(
    () =>
      snapshot("CREATE TABLE t(id INT);CREATE TABLE s PARTITION OF t DEFAULT;"),
    /partitioned parent/,
  );
  const run = (rows) => introspectSchema(async () => rows, pg, schema);
  const index =
    "CREATE INDEX ix ON ONLY app.zgroup(label) WHERE label=' ON ONLY ';";
  const result = await run([
    {
      version: "19",
      name: "labels",
      kind: "v",
      ddl: view.replace("app.labels", "labels"),
    },
    {
      version: "19",
      name: "achild",
      kind: "r",
      ddl: child.replace("app.achild", "achild"),
    },
    {
      version: "19",
      name: "zgroup",
      kind: "p",
      ddl: parent.replace("app.zgroup", "zgroup") + index,
    },
  ]);
  assert.match(result.sql, /INDEX "ix" ON "zgroup"/);
  assert.match(result.sql, /' ON ONLY '/);
});
test("MySQL catalog view projection requires the expected default security mode and aliases", async () => {
  const inventory = [
    { version: mysql.version, name: "my_view", kind: "SIMPLE_VIEW" },
    { version: mysql.version, name: "docs", kind: "BASE TABLE" },
  ];
  const run = (response) =>
    introspectSchema(
      async (sql) => {
        if (sql.startsWith("SELECT")) return inventory;
        if (sql.startsWith("SHOW CREATE TABLE"))
          return [
            { Table: "docs", "Create Table": "CREATE TABLE docs(id INT);" },
          ];
        assert.equal(sql, "SHOW CREATE VIEW `app`.`my_view`");
        return response;
      },
      mysql,
      schema,
    );
  const text =
    "CREATE ALGORITHM=UNDEFINED DEFINER=`admin`@`localhost` SQL SECURITY DEFINER VIEW `my_view` AS select `app`.`docs`.`id` AS `id` from `app`.`docs` where (`docs`.`id` > 2)";
  const rows = (value) => [{ View: "my_view", "Create View": value }];
  const result = await run(rows(text));
  assert.equal(result.sql, readSnapshot(result, mysql));
  assert.doesNotMatch(result.sql, /admin|localhost|DEFINER/);
  assert.match(result.sql, /CREATE VIEW `my_view` AS SELECT `id` FROM `docs`/);
  for (const invalid of [[], [{}]])
    await assert.rejects(run(invalid), /Incomplete SHOW/);
  for (const invalid of [
    null,
    text.replace("UNDEFINED", "MERGE"),
    text.replace("SECURITY DEFINER", "SECURITY INVOKER"),
    text.replace("AS `id`", "AS `renamed`"),
    text.replace("select `app`.`docs`.`id`", "select 2"),
  ])
    await assert.rejects(run(rows(invalid)), /MySQL view/);
});
