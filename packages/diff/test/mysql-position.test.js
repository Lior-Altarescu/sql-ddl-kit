import assert from "node:assert/strict";
import test from "node:test";
import { buildSchema } from "sql-ddl-kit";
import { stationaryColumns } from "../dist/mysql-position.js";
import { optimizeMysqlColumns } from "../dist/render.js";
import { previewDDL, compareSchemas } from "../dist/analysis.js";
const target = { dialect: "mysql", version: "26.10" };
const ddl = (columns) => "CREATE TABLE t(" + columns + ") ENGINE=InnoDB;";
function* permutation(list) {
  if (!list.length) yield [];
  for (const c of list)
    for (const rest of permutation(list.filter((x) => x !== c)))
      yield [c, ...rest];
}
test("MySQL movement count matches an exhaustive minimum for every six-column permutation", () => {
  const cols = ["a", "b", "c", "d", "e", "f"];
  for (const desired of permutation(cols)) {
    const keep = stationaryColumns(cols, desired, new Set());
    let longest = 0;
    for (let mask = 1; mask < 64; mask++) {
      const sub = desired.filter((_, i) => (mask >> i) & 1);
      if (sub.join("") === sub.sort().join(""))
        longest = Math.max(longest, sub.length);
    }
    assert.equal(keep.size, longest);
    const table = (names) => ddl(names.map((x) => x + " INT").join(","));
    const sql = previewDDL(table(cols), table(desired), target);
    assert.equal(
      sql.match(/MODIFY COLUMN/g)?.length ?? 0,
      cols.length - longest,
    );
  }
  assert.deepEqual([...stationaryColumns(["a"], ["b", "a"], new Set())], ["a"]);
});
test("MySQL fuses independent changes while retaining rename-only edits", () => {
  const a = ddl("a INT,b INT,c INT,d INT");
  const b = ddl("four INT, c INT, one BIGINT, b INT");
  const sql =
    "ALTER TABLE t RENAME COLUMN a TO one; ALTER TABLE t RENAME COLUMN d TO four; ALTER TABLE t MODIFY COLUMN one BIGINT; ALTER TABLE t MODIFY COLUMN four INT FIRST;";
  const apply = (left, right, text, callback) =>
    optimizeMysqlColumns(
      buildSchema(left, target),
      buildSchema(right, target),
      text,
      target,
      callback,
    );
  const moved = [];
  const result = apply(a, b, sql, (_, name) => moved.push(name));
  assert.deepEqual(compareSchemas(a + result, b, target), []);
  assert.equal(moved.length, 2);
  assert.match(result, /CHANGE COLUMN/);
  assert.match(result, /MODIFY COLUMN/);
  const renamed = apply(
    a,
    ddl("one INT,b BIGINT,c INT,d INT"),
    "ALTER TABLE t RENAME COLUMN a TO one; ALTER TABLE t MODIFY COLUMN b BIGINT;",
  );
  assert.match(renamed, /RENAME COLUMN/);
  assert.equal(apply(a, a, ""), "");
  const alter = "ALTER TABLE t MODIFY COLUMN b BIGINT;";
  for (const more of [
    "CREATE TABLE y(i int);",
    "ALTER TABLE q MODIFY COLUMN x INT;",
    "ALTER TABLE t DROP COLUMN c;",
    "ALTER TABLE t MODIFY COLUMN b INT, MODIFY COLUMN c INT;",
  ]) {
    for (const text of [more + alter, alter + more])
      assert.equal(apply(a, a, text), text);
  }
  for (const extra of [
    "z INT GENERATED ALWAYS AS (b+1) STORED",
    "z INT REFERENCES p(i)",
    "z INT DEFAULT (2+5)",
  ]) {
    const src = ddl("b INT," + extra);
    assert.equal(apply(src, src.replace("b INT", "b BIGINT"), alter), alter);
  }
});
