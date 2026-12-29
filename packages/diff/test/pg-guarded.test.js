import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";
const pg = { dialect: "postgresql", version: "18" };
const table = "CREATE TABLE records(id int)";
const plain = table + ";",
  part = table + " PARTITION BY LIST(id);";
const child = "CREATE TABLE sub PARTITION OF records FOR VALUES IN (1);";
const opts = { transaction: true, rebuildEmptyTables: [["records"]] };
test("Repartitioning requires explicit names, an empty-table guard and one transaction", () => {
  const result = diffSchemas(plain, part, pg, opts);
  assert.equal(result.identical, false);
  assert.equal(result.risk.changes[0].table_locks, "reads_and_writes_blocked");
  assert.equal("lock_mode" in result.risk.changes[0], false);
  assert.equal(result.rollbackSQL, null);
  assert.equal(result.risk.level, "critical");
  assert.deepEqual(
    result.risk.changes.map((c) => c.kind),
    ["drop", "add"],
  );
  assert.match(
    result.sql,
    /^BEGIN;.*row_security = off.*LOCK TABLE "records".*EXISTS .*DROP TABLE "records" RESTRICT;.*PARTITION BY LIST.*COMMIT;$/s,
  );
  assert.throws(() => diffSchemas(plain, part, pg), /partition bounds/);
  assert.throws(
    () => diffSchemas(plain, part, pg, { ...opts, transaction: false }),
    /transaction/,
  );
  assert.throws(() => diffSchemas(plain, plain, pg, opts), /changed partition/);
  assert.throws(() => diffSchemas(plain, "", pg, opts), /changed partition/);
  assert.throws(
    () => diffSchemas(part + child, plain, pg, opts),
    /every existing partition/,
  );
  assert.throws(
    () =>
      diffSchemas(plain, part, pg, {
        ...opts,
        rebuildEmptyTables: [["records"], ["records"]],
      }),
    /Duplicate/,
  );
  const named = { ...opts, rebuildEmptyTables: [["records"], ["sub"]] };
  assert.match(
    diffSchemas(part + child, plain, pg, named).sql,
    /DROP TABLE "records" RESTRICT/,
  );
  assert.match(
    diffSchemas(
      part + child,
      (part + child).replaceAll("records", "ranges"),
      pg,
      named,
    ).sql,
    /CREATE TABLE "ranges"/,
  );
  const odd = diffSchemas(
    plain.replace("records", '"a$empty$"'),
    part.replace("records", '"a$empty$"'),
    pg,
    { ...opts, rebuildEmptyTables: [["a$empty$"]] },
  );
  assert.match(odd.sql, /DO \$xempty\$/);
});
test("A standalone partition can attach without a rebuild", () => {
  const a = part + "CREATE TABLE sub(id int);";
  assert.match(
    diffSchemas(a, part + child, pg, { transaction: true }).sql,
    /ATTACH PARTITION/,
  );
  assert.throws(
    () =>
      diffSchemas(
        a + "CREATE INDEX x ON sub(id);",
        part + child + "CREATE INDEX x ON sub(id);",
        pg,
        { transaction: true },
      ),
    /partition bounds/,
  );
});
test("Postgres view recreation is explicit, ordered and marked critical", () => {
  const a = "CREATE TABLE t(i INT, j INT); CREATE VIEW v AS SELECT i,j FROM t;";
  const opt = { transaction: true, recreateViews: [["v"]] };
  const result = diffSchemas(a, a.replace("i,j", "i"), pg, opt);
  assert.equal(result.risk.level, "critical");
  assert.match(result.sql, /DROP VIEW "v";.*CREATE VIEW v/s);
  assert.throws(() => diffSchemas(plain, plain, pg, opt), /manual review/);
  assert.equal(diffSchemas(a, a, pg, opt).identical, true);
});
test("Collations must exist before columns use them and drop after dependent changes", () => {
  const a =
    'CREATE COLLATION c FROM "POSIX"; CREATE TABLE t(i TEXT COLLATE c);';
  const b =
    "CREATE COLLATION n (provider=icu,locale='en'); CREATE TABLE t(i TEXT COLLATE n);";
  assert.match(
    diffSchemas(a, b, pg).sql,
    /CREATE COLLATION n.*ALTER TABLE.*DROP COLLATION "c" RESTRICT/s,
  );
  assert.throws(
    () => diffSchemas(a, a.replace("POSIX", "C"), pg),
    /manual review/,
  );
  for (const x of ["FROM c extra", "(locale=1)"])
    assert.throws(
      () => diffSchemas("", "CREATE COLLATION c " + x, pg),
      /manual review/,
    );
});
test("A rebuild cannot be combined with a rename or removed execution options",()=>{
 assert.throws(()=>diffSchemas(plain,part,pg,{...opts,renames:[{object:"table",from:["records"],to:["x"]}]}),/manual review/);
 assert.throws(()=>diffSchemas(plain,part,pg,{...opts,online:true}),/Removed diff option/);
 const view='CREATE VIEW item AS SELECT 1;';
 assert.equal(diffSchemas(view,view,pg).identical,true);
 assert.throws(()=>diffSchemas('', 'CREATE COLLATION a FROM b c;',pg),/manual review/);
});
test('Rebuild restores unchanged dependent policies under the same lock',()=>{
 const policy="CREATE POLICY p ON records USING (true);";
 const result=diffSchemas(plain+policy,part+policy,pg,opts);
 assert.match(result.sql,/LOCK TABLE.*DROP POLICY.*DROP TABLE.*CREATE TABLE.*CREATE POLICY.*COMMIT;/s);
 assert.equal(result.risk.level,"critical");
});
