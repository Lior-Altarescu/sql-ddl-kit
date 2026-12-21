import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas } from "../dist/index.js";

const mysql = { dialect: "mysql" };
function schema(
  parent = "p",
  type = "INT",
  action = "RESTRICT",
  childType = type,
) {
  return `CREATE TABLE ${parent}(tenant INT,id ${type},PRIMARY KEY(tenant,id));CREATE TABLE c(tenant INT,pid ${childType},CONSTRAINT fk FOREIGN KEY(tenant,pid) REFERENCES ${parent}(tenant,id) ON DELETE ${action});`;
}

test("MySQL retains the same supporting index across named composite FK replacements", () => {
  const before = schema();
  for (const after of [schema("q"), schema("p", "INT", "CASCADE")]) {
    const plan = diffSchemas(before, after, mysql);
    assert.match(
      plan.sql,
      /DROP FOREIGN KEY .*fk.*;[\s\S]*ADD CONSTRAINT .*fk.* FOREIGN KEY/,
    );
    assert.doesNotMatch(plan.sql, /DROP INDEX/);
  }
  assert.throws(
    () =>
      diffSchemas(
        before,
        before.replace("CONSTRAINT fk", "CONSTRAINT new_fk"),
        mysql,
      ),
    /implicit index/,
  );
});

test("MySQL never silently suspends a retained composite FK while changing its column types", () => {
  const before = schema();
  for (const after of [
    schema("p", "BIGINT"),
    schema("p", "INT UNSIGNED"),
    schema("p", "BIGINT", "RESTRICT", "INT"),
  ])
    assert.throws(
      () => diffSchemas(before, after, mysql),
      /retained MySQL foreign key/,
    );
  const changed = schema("p", "BIGINT", "CASCADE");
  const { sql } = diffSchemas(before, changed, mysql);
  assert.match(
    sql,
    /DROP FOREIGN KEY[\s\S]*MODIFY COLUMN[\s\S]*MODIFY COLUMN[\s\S]*ADD CONSTRAINT/,
  );
  assert.match(
    diffSchemas(
      before.replace("pid INT,", "pid INT,n INT,"),
      before.replace("pid INT,", "pid INT,n BIGINT,"),
      mysql,
    ).sql,
    /MODIFY COLUMN/,
  );
});
