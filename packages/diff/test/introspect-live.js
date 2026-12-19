import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildSchema } from "sql-ddl-kit";
import { client } from "./introspect-client.js";
import { introspectSchema, readSnapshot } from "../dist/introspect.js";
const [id, dialect, version, schema] = process.argv.slice(2);
const pg = dialect === "postgresql";
const query = client(id, dialect, schema);
const target = { dialect, version };
const capture = () => introspectSchema(query, target, schema);
const write = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? ["psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"]
        : ["mysql", "-uroot", schema]),
    ],
    { input },
  );
const snapshot = await capture();
const sql = readSnapshot(JSON.parse(JSON.stringify(snapshot)), target);
assert.equal(sql, snapshot.sql);
const model = buildSchema(sql, target);
assert.equal(model.tables.length, pg ? 2 : 3);
assert.equal(model.relationships.length, 1);
assert.ok(model.indexes.some((i) => i.name[0] === "by_label"));
if (pg) assert.match(sql, /START WITH 12/);
else assert.match(sql, /SPATIAL INDEX/);
write("INSERT INTO ddl_check.docs(label) VALUES ('Alpha');");
assert.deepEqual(await capture(), snapshot);
write("ALTER TABLE ddl_check.docs ADD COLUMN added INT;");
assert.notDeepEqual(await capture(), snapshot);
write(`
 CREATE VIEW ddl_check.zview AS SELECT id, amount FROM ddl_check.docs WHERE amount > 0;
 CREATE VIEW ddl_check.aview AS SELECT id FROM ddl_check.zview;
`);
const viewed = await capture();
assert.equal(readSnapshot(viewed, target), viewed.sql);
assert.equal(buildSchema(viewed.sql, target).views.length, 2);
assert.ok(viewed.sql.indexOf("zview") < viewed.sql.indexOf("aview"));
assert.doesNotMatch(viewed.sql, /DEFINER|localhost/);
write(
  "CREATE OR REPLACE VIEW ddl_check.zview AS SELECT id, amount FROM ddl_check.docs WHERE amount > 5;",
);
assert.notEqual((await capture()).sql, viewed.sql);
if (pg) {
  write(`
 CREATE TABLE ddl_check.zparent (region INT NOT NULL, id INT PRIMARY KEY, amount INT DEFAULT 3) PARTITION BY RANGE(id);
 CREATE TABLE ddl_check.achild PARTITION OF ddl_check.zparent FOR VALUES FROM (1) TO (5);
 CREATE TABLE ddl_check.bchild PARTITION OF ddl_check.zparent DEFAULT;
 CREATE INDEX parent_ix ON ddl_check.zparent(amount);
 CREATE INDEX child_ix ON ddl_check.achild(region);
 CREATE TABLE ddl_check.list_data (id INT NOT NULL) PARTITION BY LIST(id);
 CREATE TABLE ddl_check.list_child PARTITION OF ddl_check.list_data FOR VALUES IN (4,5);
 CREATE TABLE ddl_check.hash_data (id INT NOT NULL) PARTITION BY HASH(id);
 CREATE TABLE ddl_check.hash_child PARTITION OF ddl_check.hash_data FOR VALUES WITH (modulus 2,remainder 0);
 `);
  const partitioned = await capture();
  const tree = buildSchema(partitioned.sql, target);
  assert.equal(tree.tables.filter((t) => t.partitionOf).length, 4);
  assert.equal(tree.getTable("achild").columns.length, 3);
  assert.deepEqual(tree.indexes.map((i) => i.name[0]).sort(), [
    "by_label",
    "child_ix",
    "parent_ix",
  ]);
  assert.equal(partitioned.sql, readSnapshot(partitioned, target));
  write("ALTER TABLE ddl_check.achild ALTER COLUMN amount SET DEFAULT 6;");
  await assert.rejects(capture, /Unsupported catalog object/);
  write("ALTER TABLE ddl_check.achild ALTER COLUMN amount SET DEFAULT 3;");
  assert.equal((await capture()).sql, partitioned.sql);
  write(
    "CREATE SCHEMA other;CREATE TABLE other.hidden PARTITION OF ddl_check.list_data FOR VALUES IN (6);",
  );
  await assert.rejects(capture, /Unsupported catalog object/);
  write("DROP TABLE other.hidden;");
  write(
    "CREATE VIEW ddl_check.unsupported WITH (security_barrier=true) AS SELECT id FROM ddl_check.docs;",
  );
} else {
  write(
    "CREATE SQL SECURITY INVOKER VIEW ddl_check.unsupported AS SELECT id FROM ddl_check.docs;",
  );
}
await assert.rejects(capture, /Unsupported catalog object/);
write("DROP VIEW ddl_check.unsupported;");
write(
  "CREATE VIEW ddl_check.unsupported AS SELECT id AS changed FROM ddl_check.docs;",
);
await assert.rejects(capture, /alias|Expected|Unexpected/);
console.log(
  dialect,
  version,
  "verified live views, dependency ordering, drift, security and rejected metadata",
  pg ? "including partition catalogs" : "",
);
