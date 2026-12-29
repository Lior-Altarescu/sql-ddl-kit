import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, generate, parse } from "sql-ddl-kit";
for (const version of ["18", "19"])
  test(
    "PostgreSQL " + version + " covering index dependencies and NULL ordering",
    () => {
      const pg = { dialect: "postgresql", version };
      const ddl =
        "CREATE TABLE t(a int,b text,c text); CREATE INDEX ix ON t(a DESC NULLS LAST) INCLUDE(b,c);";
      const sql = generate(parse(ddl, pg), pg);
      assert.match(sql, /DESC NULLS LAST\) INCLUDE \("b", "c"\)/);
      assert.deepEqual(
        buildSchema(sql + " ALTER TABLE t RENAME COLUMN b TO d;", pg).indexes[0]
          .include,
        ["d", "c"],
      );
      assert.equal(
        buildSchema(sql + " ALTER TABLE t DROP COLUMN c;", pg).indexes.length,
        0,
      );
      for (const list of ["b,b", "a", "missing"])
        assert.throws(
          () => buildSchema(ddl.replace("b,c", list), pg),
          /Invalid included/,
        );
      assert.equal(
        buildSchema(ddl.replace("DESC NULLS LAST", "NULLS FIRST"), pg)
          .indexes[0].columns[0].nulls,
        "FIRST",
      );
      assert.throws(() => parse(ddl.replace("LAST", "MIDDLE"), pg), /LAST/);
    },
  );
