import assert from "node:assert/strict";
import test from "node:test";
import { DDLKit } from "sql-ddl-kit";
import { diff, diffSchemas, planPreflight, SchemaDiff } from "../dist/index.js";

const table = (body, options = "CHARSET=utf8mb4 COLLATE=utf8mb4_bin") =>
  "CREATE TABLE t(" + body + ") ENGINE=InnoDB " + options + ";";
const review = { reviewOnly: true };

for (const version of ["8.4", "9.7", "26.7", "26.10"]) {
  const mysql = { dialect: "mysql", version };
  test(
    version +
      " review returns the full table-level migration and protects every statement",
    () => {
      const wide = "CHARSET=utf8mb4 COLLATE=utf8mb4_bin";
      const narrow = "CHARSET=utf8mb3";
      const compressed = " ROW_FORMAT=COMPRESSED";
      const text = "v VARCHAR(100)";
      const generated =
        "doc JSON, v VARCHAR(36) AS (json_unquote(json_extract(doc,'$._id'))) STORED, KEY ix(v)";
      const cases = [
        ["curr_collation", text, wide, narrow],
        ["curr_collation_curr_compression", text, wide + compressed, narrow],
        ["curr_compressed", text, wide + compressed, wide],
        [
          "curr_compressed_dest_collation",
          generated,
          narrow + compressed,
          wide,
        ],
      ];
      const schema = (i) =>
        cases
          .map(([name, body, ...options]) =>
            table(body, options[i]).replace("TABLE t(", "TABLE " + name + "("),
          )
          .join("\n");
      const source = schema(0);
      const desired = schema(1) + "\nCREATE TABLE extra(i INT);";
      const options = {
        structuredStatements: true,
        combineCompatibleAlters: true,
      };
      assert.throws(
        () => diffSchemas(source, desired, mysql, options),
        (e) => e.code === "MYSQL_CHARSET_DOWNGRADE" && e.reviewAvailable,
      );
      const plan = diffSchemas(source, desired, mysql, {
        ...options,
        ...review,
      });
      assert.equal(plan.reviewOnly, true);
      assert.equal(plan.risk.dataLoss, true);
      assert.equal(plan.risk.level, "critical");
      assert.match(JSON.stringify(plan.risk.changes), /four-byte/);
      assert.deepEqual(
        new Set(plan.statements.map((s) => s.table)),
        new Set([...cases.map(([name]) => name), "extra"]),
      );
      assert.ok(
        plan.statements.every(
          (s) => s.reviewOnly && s.risk.requiresManualReview,
        ),
      );
      assert.equal(plan.statements.filter((s) => s.risk.dataLoss).length, 2);
      assert.equal(plan.sql.match(/ROW_FORMAT=DEFAULT/g)?.length, 3);
      assert.match(plan.sql, /json_extract.*STORED/i);
      assert.equal(
        diffSchemas(source + "\n" + plan.sql, desired, mysql).sql,
        "",
      );
      assert.throws(
        () =>
          diffSchemas(source, desired.replace("utf8mb3", "latin1"), mysql, {
            ...options,
            ...review,
          }),
        (e) => e.code === "MANUAL_REVIEW_REQUIRED" && !e.reviewAvailable,
      );
    },
  );

  test(
    version +
      " SHOW CREATE may repeat the charset on ordinary and generated columns",
    () => {
      for (const suffix of [
        " DEFAULT NULL",
        " AS (json_unquote(json_extract(doc,'$.key'))) STORED",
      ]) {
        const a = table(
          "doc JSON, v VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin" +
            suffix +
            ", KEY ix(v)",
        );
        for (const b of [
          a.replace("CHARACTER SET utf8mb4 ", ""),
          a.replace("CHARACTER SET utf8mb4 COLLATE utf8mb4_bin", ""),
        ]) {
          assert.equal(diffSchemas(a, b, mysql).sql, "");
          assert.equal(new SchemaDiff(mysql).compare(b, a).identical, true);
        }
        for (const b of [
          a.replace("utf8mb4_bin", "utf8mb4_general_ci"),
          a.replace("50", "20"),
          a.replace("utf8mb4 COLLATE utf8mb4_bin", "latin1 COLLATE latin1_bin"),
          a.replace(" COLLATE utf8mb4_bin", ""),
        ])
          assert.match(diffSchemas(a, b, mysql).sql, /MODIFY COLUMN/);
      }
    },
  );

  test(
    version +
      " visibility changes preserve the index, including guarded SHOW CREATE output",
    () => {
      const a = table("v INT, KEY ix(v) /*!80000 INVISIBLE */"),
        b = table("v INT, KEY ix(v)");
      assert.equal(
        diffSchemas(a, b, mysql).sql,
        "ALTER TABLE `t` ALTER INDEX `ix` VISIBLE;",
      );
      assert.equal(
        diffSchemas(b, a, mysql).sql,
        "ALTER TABLE `t` ALTER INDEX `ix` INVISIBLE;",
      );
      const standalone = table("v INT") + "CREATE INDEX ix ON t(v);";
      assert.match(diffSchemas(standalone, a, mysql).sql, /ALTER INDEX/);
      const opts = { mysqlAlterIndexes: true };
      assert.match(
        diffSchemas(table("v INT"), a, mysql, opts).sql,
        /ALTER TABLE .* ADD INDEX .* INVISIBLE/,
      );
      assert.match(
        diffSchemas(a, table("v INT"), mysql, opts).sql,
        /ALTER TABLE .* DROP INDEX/,
      );
    },
  );

  test(
    version +
      " primary key replacement checks collisions on the indexed prefix",
    () => {
      const a = table("id INT,v VARCHAR(36), PRIMARY KEY(id,v)"),
        b = a.replace("id,v)", "id,v(10))");
      assert.match(
        diffSchemas(a, b, mysql).sql,
        /DROP PRIMARY KEY, ADD PRIMARY KEY .*\(10\)/,
      );
      assert.match(
        planPreflight(a, b, mysql).checks.find(
          (c) => c.kind === "duplicate-key",
        ).sql,
        /LEFT\(`v`, 10\)/,
      );
      assert.equal(
        diffSchemas(b, b.replace("v(10)", "v(10) ASC"), mysql).sql,
        "",
      );
    },
  );

  test(
    version +
      " review-only conversion retains other statements, warns about data loss and respects strict mode",
    () => {
      const a = table(
        "v VARCHAR(100)",
        "CHARSET=utf8mb4 COLLATE=utf8mb4_bin ROW_FORMAT=COMPRESSED",
      );
      const b =
        table("v VARCHAR(100)", "CHARSET=utf8mb3") +
        "CREATE TABLE extra(i INT);";
      assert.throws(() => diffSchemas(a, b, mysql), /manual review/);
      assert.throws(() => new SchemaDiff(mysql).compare(a, b), /manual review/);
      assert.throws(
        () => diffSchemas(a, b, { ...mysql, sqlMode: "" }, review),
        /strict/,
      );
      assert.throws(
        () => diffSchemas(a, b.replace("utf8mb3", "latin1"), mysql, review),
        /manual review/,
      );
      const plan = diffSchemas(a, b, mysql, review);
      assert.equal(plan.reviewOnly, true);
      assert.equal(plan.risk.level, "critical");
      assert.match(JSON.stringify(plan.risk), /four-byte/);
      assert.match(plan.sql, /CHARSET=utf8mb3/);
      assert.match(plan.sql, /ROW_FORMAT=DEFAULT/);
      assert.match(plan.sql, /CREATE TABLE `extra`/);
      assert.equal(diffSchemas(a + plan.sql, b, mysql).identical, true);
      assert.equal(
        diffSchemas(a, a.replace(" ROW_FORMAT=COMPRESSED", ""), mysql).sql,
        "ALTER TABLE `t` ROW_FORMAT=DEFAULT;",
      );
    },
  );

  test(
    version +
      " generated column conversion retains the expression, storage and index",
    () => {
      for (const storage of ["STORED", "VIRTUAL"]) {
        const body =
          "doc JSON, v VARCHAR(36) AS (json_unquote(json_extract(doc,'$._id'))) " +
          storage +
          ", KEY ix(v)";
        const a = table(body, "CHARSET=utf8mb3"),
          b = table(body);
        const result = diffSchemas(a, b, mysql, review);
        assert.match(result.sql, /MODIFY COLUMN .*json_extract/i);
        assert.match(result.sql, new RegExp(storage, "i"));
        assert.doesNotMatch(result.sql, /DROP INDEX/);
        assert.equal(diffSchemas(a + result.sql, b, mysql).sql, "");
      }
    },
  );

  test(
    version +
      " ignoreColumnOrder applies to comparison and replay without silencing edits",
    () => {
      const a = table("a INT,b INT"),
        b = table("b INT,a INT");
      const kit = new DDLKit(mysql).use(diff);
      assert.match(kit.diff(a, b).sql, /FIRST|AFTER/);
      const opts = { ignoreColumnOrder: true };
      assert.equal(
        kit.diff(kit.buildSchema(a), kit.buildSchema(b), opts).identical,
        true,
      );
      const plan = kit.diff(a, table("b BIGINT,c INT,a INT"), opts);
      assert.match(plan.sql, /MODIFY COLUMN/);
      assert.match(plan.sql, /ADD COLUMN/);
      assert.doesNotMatch(plan.sql, /FIRST|AFTER/);
    },
  );

  test(
    version +
      " unknown, conflicting and duplicate attributes never disappear during normalization",
    () => {
      const a = table("v VARCHAR(20)");
      for (const attr of [
        "CHARSET utf8mb4 CHARSET latin1",
        "COLLATE utf8mb4_bin COLLATE utf8mb4_bin",
        "COLLATE unknown_name",
        "CHARSET latin1 COLLATE utf8mb4_bin",
      ]) {
        assert.match(
          diffSchemas(table("v VARCHAR(20) " + attr), a, mysql).sql,
          /MODIFY COLUMN/,
        );
      }
      assert.throws(
        () => diffSchemas(a, a, mysql, { ignoreColumnOrder: "false" }),
        /boolean/,
      );
      assert.equal(
        diffSchemas(a, a.replace(";", " ROW_FORMAT=DEFAULT;"), mysql).sql,
        "",
      );
      const pk = table("i INT,PRIMARY KEY(i)");
      assert.equal(
        diffSchemas(pk, pk.replace("KEY(i)", "KEY(i ASC)"), mysql).sql,
        "",
      );
      assert.match(
        diffSchemas(pk, pk.replace("KEY(i)", "KEY(i DESC)"), mysql).sql,
        /DESC/,
      );
    },
  );

  test(
    version +
      " review encoding retains explicit column collations and functional index parts",
    () => {
      const body = "v VARCHAR(20) CHARACTER SET latin1 COLLATE latin1_bin";
      const a = table(body, "CHARSET=utf8mb3"),
        b = table(body);
      assert.match(
        diffSchemas(a, b, mysql, review).sql,
        /CHARACTER SET latin1 COLLATE latin1_bin/,
      );
      const next = table(body + ",KEY ix((lower(v)))");
      assert.match(
        diffSchemas(b, next, mysql, { mysqlAlterIndexes: true }).sql,
        /ADD INDEX.*lower/i,
      );
      assert.match(
        diffSchemas("", next, mysql, { mysqlAlterIndexes: true }).sql,
        /CREATE TABLE/,
      );
    },
  );
}
