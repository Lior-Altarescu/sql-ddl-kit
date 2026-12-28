import assert from "node:assert/strict";
import test from "node:test";
import { diffSchemas, MigrationReviewError } from "../dist/index.js";

const target = { dialect: "mysql", version: "8.4" };
const opts = {
  structuredStatements: true,
  combineCompatibleAlters: true,
  mysqlAlterIndexes: true,
  ignoreColumnOrder: true,
};
const table = (body, tail = "") =>
  "CREATE TABLE t(" +
  body +
  ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci " +
  tail +
  ";";
const oldKey = "old_id BIGINT NOT NULL,v INT,PRIMARY KEY(old_id)";
const newKey = "v INT,new_id BIGINT NOT NULL,PRIMARY KEY(new_id)";

test("replace primary columns atomically and retain destructive review", () => {
  for (const [left, right, layout] of [
    [oldKey, newKey],
    ["old_id BIGINT PRIMARY KEY,v INT", "v INT,new_id BIGINT PRIMARY KEY"],
    [
      oldKey.replace("NOT NULL", "NOT NULL AUTO_INCREMENT"),
      newKey.replace("NOT NULL", "NOT NULL AUTO_INCREMENT"),
    ],
    [
      "a INT,b INT,v INT,PRIMARY KEY(a,b)",
      "v INT,d INT,e INT,PRIMARY KEY(d,e)",
    ],
    ["a INT,b INT,v INT,PRIMARY KEY(a,b)", "b INT,v INT,PRIMARY KEY(b)"],
    [
      "a INT,b INT,PRIMARY KEY(a,b)",
      "b INT,d INT,PRIMARY KEY(d,b)",
      "PARTITION BY HASH(b) PARTITIONS 2",
    ],
  ]) {
    const a = table(left, layout),
      b = table(right, layout);
    for (const options of [
      opts,
      { ...opts, reviewOnly: true },
      { structuredStatements: true },
    ]) {
      const plan = diffSchemas(a, b, target, options);
      assert.match(plan.sql, /DROP PRIMARY KEY, ADD PRIMARY KEY.*DROP COLUMN/s);
      if (left === oldKey) assert.equal(plan.statements.length, 1);
      assert.equal(plan.risk.dataLoss, true);
      assert.equal(plan.risk.requiresManualReview, true);
      assert.equal(
        diffSchemas(a + plan.sql, b, target, options).identical,
        true,
      );
    }
  }
});

test("release foreign key before replacing its parent column and restore it afterwards", () => {
  const child =
    "CREATE TABLE child(ref BIGINT, KEY ix(ref), CONSTRAINT fk FOREIGN KEY(ref) REFERENCES t(old_id));";
  const a = table(oldKey) + child,
    b = table(newKey) + child.replace("old_id", "new_id");
  const plan = diffSchemas(a, b, target, opts);
  assert.match(
    plan.sql,
    /DROP FOREIGN KEY.*DROP PRIMARY KEY.*ADD PRIMARY KEY.*ADD CONSTRAINT.*REFERENCES.*new_id/s,
  );
  assert.equal(diffSchemas(a + plan.sql, b, target, opts).sql, "");
  assert.throws(
    () => diffSchemas(a, table(newKey) + child, target, opts),
    MigrationReviewError,
  );
});

test("generated JSON expressions converge without hiding expression or storage changes", () => {
  const desired = table(
    "payload JSON, n BIGINT GENERATED ALWAYS AS (JSON_EXTRACT(payload,'$.value'))",
  );
  const actual = table(
    "payload json DEFAULT NULL, n bigint AS (json_extract(`payload`,_utf8mb4'$.value')) VIRTUAL",
  );
  for (const sql of [
    desired,
    desired.replace("JSON_EXTRACT(payload,'$.value')", "payload->'$.value'"),
  ]) {
    assert.equal(diffSchemas(actual, sql, target, opts).identical, true);
  }
  assert.throws(
    () =>
      diffSchemas(
        actual,
        desired.replace(")) ENGINE", ") STORED) ENGINE"),
        target,
        opts,
      ),
    MigrationReviewError,
  );
  for (const changed of [
    desired.replace("$.value", "$.other"),
    desired.replace("'$.value'", "_latin1'$.value'"),
  ])
    assert.match(
      diffSchemas(actual, changed, target, opts).sql,
      /MODIFY COLUMN/,
    );
});

test("partition-name-only changes are visible independently of inherited engine options", () => {
  const a = table(
    "id INT,bucket INT",
    "PARTITION BY LIST(bucket) (PARTITION p0 VALUES IN (0) ENGINE=InnoDB,PARTITION p1 VALUES IN (1) ENGINE=InnoDB)",
  );
  const b = a
    .replaceAll(" ENGINE=InnoDB,", ",")
    .replace(" ENGINE=InnoDB)", ")");
  assert.equal(diffSchemas(a, b, target, opts).identical, true);
  const changed = b.replace("p0", "first_part");
  const plan = diffSchemas(a, changed, target, opts);
  assert.equal(plan.risk.changes[0].partitionNamesOnly, true);
  assert.match(plan.risk.changes[0].reasons.join(" "), /Only partition names/);
  assert.equal(diffSchemas(a + plan.sql, changed, target, opts).sql, "");
  assert.equal(
    diffSchemas(a, changed.replace("(0)", "(2)"), target, opts).risk.changes[0]
      .partitionNamesOnly,
    undefined,
  );
});

test("child-only snapshots can resolve external keys without scheduling parent changes", () => {
  const snapshot = (sql) => ({
    format: "sql-ddl-kit-diff/v1",
    ...target,
    schema: "sample",
    sql,
  });
  const desired = snapshot(
    "CREATE TABLE child(id INT PRIMARY KEY,parent_id INT,CONSTRAINT fk_parent FOREIGN KEY(parent_id) REFERENCES parent(id));",
  );
  const parent = "CREATE TABLE parent(id INT NOT NULL);";
  const options = {
    ...opts,
    referenceSchema: snapshot(parent + "CREATE UNIQUE INDEX uq ON parent(id);"),
  };
  const plan = diffSchemas("", desired, target, options);
  assert.match(plan.sql, /CREATE TABLE `child`/);
  assert.doesNotMatch(plan.sql, /CREATE TABLE `parent`/);
  assert.equal(diffSchemas(desired, desired, target, options).sql, "");
  assert.throws(
    () => diffSchemas("", desired, target, { referenceSchema: parent }),
    MigrationReviewError,
  );
  assert.throws(
    () => diffSchemas("", desired, target),
    /Missing foreign key target/,
  );
});

test("normalize generated strings only for matching character sets", () => {
  const ddl = table(
    "p JSON, label VARCHAR(40) AS (COALESCE(p->>'$.name','missing')) STORED",
  );
  const catalog = table(
    "p JSON DEFAULT NULL, label VARCHAR(40) CHARACTER SET utf8mb4 AS (coalesce(json_unquote(json_extract(`p`,_utf8mb4'$.name')),_utf8mb4'missing')) STORED",
  );
  assert.equal(diffSchemas(catalog, ddl, target, opts).sql, "");
  assert.notEqual(
    diffSchemas(
      catalog,
      ddl,
      { ...target, connectionCharacterSet: "latin1" },
      opts,
    ).sql,
    "",
  );
  assert.notEqual(
    diffSchemas(
      catalog.replace("_utf8mb4'missing'", "_latin1'missing'"),
      ddl,
      target,
      opts,
    ).sql,
    "",
  );
  assert.notEqual(
    diffSchemas(
      catalog.replace("CHARACTER SET utf8mb4", "CHARACTER SET latin1"),
      ddl,
      target,
      opts,
    ).sql,
    "",
  );
});

test("MySQL MOD calls and infix forms preserve operand order and grouping", () => {
  const desired = table(
    "i INT,x TINYINT UNSIGNED AS (MOD(i,7)) STORED NOT NULL",
  );
  const actual = desired.replace("MOD(i,7)", "(`i` % 7)");
  for (const expr of ["mod(i,7)", "i MOD 7", "i % 7"]) {
    assert.equal(
      diffSchemas(actual, desired.replace("MOD(i,7)", expr), target, opts).sql,
      "",
    );
  }
  for (const expr of ["MOD(i,8)", "MOD(7,i)", "MOD(i+1,7)"]) {
    assert.match(
      diffSchemas(actual, desired.replace("MOD(i,7)", expr), target, opts).sql,
      /MODIFY COLUMN/,
    );
  }
});

test("MySQL multi-valued index casts converge without losing real key changes", () => {
  const desired = table(
    "p JSON, KEY ix ((CAST(JSON_EXTRACT(p,'$.items') AS CHAR(128) ARRAY)))",
  );
  const actual = table(
    "p JSON DEFAULT NULL, KEY ix ((cast(json_extract(`p`,_utf8mb4'$.items') as char(128) array)))",
  );
  for (const sql of [
    desired,
    desired.replace("JSON_EXTRACT(p,'$.items')", "p->'$.items'"),
  ])
    assert.equal(diffSchemas(actual, sql, target, opts).sql, "");
  for (const sql of [
    desired.replace("items", "other"),
    desired.replace("128", "64"),
    desired.replace(" ARRAY", ""),
    desired.replace("'$", "_latin1'$"),
  ])
    assert.match(diffSchemas(actual, sql, target, opts).sql, /DROP INDEX/);
  assert.notEqual(
    diffSchemas(
      actual,
      desired,
      { ...target, connectionCharacterSet: "latin1" },
      opts,
    ).sql,
    "",
  );
});

test("raw MySQL DDL can inherit verified matching database defaults", () => {
  const options = {
    ...opts,
    mysqlTableDefaults: {
      engine: "InnoDB",
      charset: "utf8mb4",
      collation: "utf8mb4_0900_ai_ci",
    },
  };
  const desired = "CREATE TABLE t(i INT)";
  assert.equal(diffSchemas(table("i INT"), desired, target, options).sql, "");
  assert.match(
    diffSchemas(
      table("i INT"),
      desired.replace("INT", "BIGINT"),
      target,
      options,
    ).sql,
    /MODIFY COLUMN/,
  );
  assert.throws(
    () => diffSchemas(table("i INT"), desired, target, opts),
    MigrationReviewError,
  );
  assert.throws(
    () =>
      diffSchemas(table("i INT", "COMMENT='keep'"), desired, target, options),
    MigrationReviewError,
  );
  assert.throws(
    () =>
      diffSchemas(
        table("i INT").replace("0900_ai_ci", "bin"),
        desired,
        target,
        options,
      ),
    MigrationReviewError,
  );
});

const defaults = {
  mysqlTableDefaults: {
    engine: "InnoDB",
    charset: "utf8mb4",
    collation: "utf8mb4_0900_ai_ci",
  },
  mysqlCharsetDefaultCollations: {
    utf8mb4: "utf8mb4_0900_ai_ci",
    latin1: "latin1_swedish_ci",
  },
};
function same(current, desired, options = opts) {
  const plan = diffSchemas(current, desired, target, options);
  assert.equal(plan.identical, true, plan.sql);
  assert.equal(plan.sql, "");
}
test("MySQL numeric defaults compare exact literal digits only", () => {
  for (const [type, stored, desired] of [
    ["INT", "0", "0"],
    ["INT", "0001", "+1"],
    ["FLOAT", "0", "-0.0"],
    ["BIGINT", "9223372036854775807", "9223372036854775807"],
    ["DECIMAL(32,4)", "-1.5000", "-1.5"],
    ["DECIMAL(32,4)", "0.5000", "0.5"],
    ["BOOLEAN", "0", "false"],
    ["BOOL", "1", "TRUE"],
  ])
    same(
      table(
        "v " +
          (/BOOL/.test(type) ? "tinyint(1)" : type) +
          " NOT NULL DEFAULT '" +
          stored +
          "'",
      ),
      table("v " + type + " NOT NULL DEFAULT " + desired),
    );
  for (const [type, a, b] of [
    ["INT", "'1'", "0"],
    ["VARCHAR(8)", "'01'", "'1'"],
    ["BIGINT", "'9007199254740993'", "9007199254740992"],
    ["DECIMAL(24,4)", "'9007199254740992.0001'", "9007199254740992.0002"],
    ["INT", "(0)", "0"],
    ["INT", "'0'", "1"],
  ])
    assert.match(
      diffSchemas(
        table("v " + type + " DEFAULT " + a),
        table("v " + type + " DEFAULT " + b),
        target,
      ).sql,
      /DEFAULT/,
    );
});

test("MySQL CHECK literals respect connection settings, names and values", () => {
  const a = table(
    "s varchar(8) default null,constraint ck check ((`s` in (_utf8mb4'a',_utf8mb4'b')))",
  );
  const b = table("s varchar(8),constraint ck check (s in ('a','b'))");
  same(a, b);
  const json = table(
    "p json, constraint t_chk_1 check ((json_type(`p`) = _utf8mb4'ARRAY'))",
  );
  const requested = table("p json, check(JSON_TYPE(p)='ARRAY')");
  same(json, requested);
  for (const [current, desired, config] of [
    [a, b.replace("'b'", "'c'")],
    [a.replaceAll("_utf8mb4", "_latin1"), b],
    [a, b, { connectionCharacterSet: "latin1" }],
    [a, b, { connectionCollation: "utf8mb4_bin" }],
    ["SET sql_mode='ANSI';" + a, "SET sql_mode='ANSI';" + b],
    [json, requested.replace("ARRAY", "OBJECT")],
    [json, requested.replace("check", "constraint explicit_ck check")],
    [json.replace("t_chk_1", "t_chk_other"), requested],
  ])
    assert.match(
      diffSchemas(current, desired, { ...target, ...config }).sql,
      /DROP CHECK/,
    );
});

test("MySQL unnamed unique keys consume matching indexes once", () => {
  const key = (definition) => table("a varchar(12), b int," + definition);
  for (const name of ["a", "a_2", "custom"])
    same(key("unique key " + name + "(a,b)"), key("unique(a,b)"));
  for (const suffix of [
    "(a(3))",
    "(a desc,b)",
    "((lower(a)))",
    "(a,b) invisible",
    "(a,b) using btree",
  ])
    same(key("unique key custom " + suffix), key("unique " + suffix));
  same(table("a int, unique key custom(a)"), table("a int unique"));
  same(key("unique key custom(a,b)"), key("constraint custom unique(a,b)"));
  same(
    key("unique key custom(a,b), unique key a_2(a,b)"),
    key("unique(a,b),constraint custom unique(a,b)"),
  );
  for (const [current, desired] of [
    ["key a(a,b)", "unique(a,b)"],
    ["unique key a(b,a)", "unique(a,b)"],
    ["unique key a(a,b) invisible", "unique(a,b)"],
    ["unique key a(a,b)", "unique key custom(a,b)"],
    ["unique key a(a,b)", "unique(a,b),unique(a,b)"],
    ["unique key a(a,b)", "unique(a,b),unique key a(a,b)"],
    ["unique key custom(a(3))", "unique(a(4))"],
    ["unique key custom(a desc)", "unique(a asc)"],
    ["unique key custom((lower(a)))", "unique((upper(a)))"],
  ])
    assert.match(
      diffSchemas(key(current), key(desired), target, opts).sql,
      /ADD UNIQUE/,
    );
});

test("verified MySQL charset defaults remain separate from inherited database settings", () => {
  const a = table("v varchar(12)");
  const b = "CREATE TABLE t(v varchar(12))";
  same(a, b, defaults);
  same(a, b + " DEFAULT CHARSET=utf8mb4", defaults);
  same(a, b + " COLLATE=utf8mb4_0900_ai_ci", defaults);
  same(a, b.replace("12)", "12) CHARACTER SET utf8mb4"), defaults);
  same(a, b.replace("12)", "12) COLLATE utf8mb4_0900_ai_ci"), defaults);
  same(
    b + " CHARSET=latin1 COLLATE=latin1_swedish_ci",
    b + " CHARSET=latin1",
    defaults,
  );
  same(b + " COLLATE=latin1_swedish_ci", b + " CHARSET=latin1", defaults);
  same(a, b, {
    mysqlTableDefaults: { engine: "innodb", collation: "utf8mb4_0900_ai_ci" },
  });
  assert.throws(
    () =>
      diffSchemas(a, b + " CHARSET=utf8mb4", target, {
        mysqlTableDefaults: defaults.mysqlTableDefaults,
      }),
    MigrationReviewError,
  );
  assert.throws(
    () => diffSchemas(a, b + " COLLATE=unknown_name", target, defaults),
    MigrationReviewError,
  );
  assert.match(
    diffSchemas(a, b + " COLLATE=utf8mb4_bin", target, defaults).sql,
    /COLLATE/,
  );
  for (const options of [
    { mysqlCharsetDefaultCollations: { latin1: "utf8mb4_bin" } },
    { mysqlTableDefaults: { charset: "latin1", collation: "utf8mb4_bin" } },
    { mysqlTableDefaults: { engine: "bad option" } },
    { mysqlTableDefaults: { charset: "bad charset" } },
    { mysqlOmittedTableOptions: "unknown" },
  ])
    assert.throws(() => diffSchemas(a, b, target, options), TypeError);
});

test("omitted MySQL options have an explicit policy, with replay after changes", () => {
  const a = table("id int", "COMMENT='keep' KEY_BLOCK_SIZE=8");
  const b = "CREATE TABLE t(id int)";
  const preserve = { mysqlOmittedTableOptions: "preserve" };
  const reset = { ...defaults, mysqlOmittedTableOptions: "resetToDefaults" };
  const review = { ...defaults, mysqlOmittedTableOptions: "requireReview" };
  same(a, b, preserve);
  same(table("id int"), b, review);
  assert.throws(() => diffSchemas(a, b, target, review), MigrationReviewError);
  assert.throws(
    () =>
      diffSchemas(a, b, target, {
        mysqlOmittedTableOptions: "resetToDefaults",
      }),
    MigrationReviewError,
  );
  const sql = diffSchemas(a, b, target, reset).sql;
  assert.match(sql, /KEY_BLOCK_SIZE=0/);
  assert.match(sql, /COMMENT=''/);
  const change = diffSchemas(
    a,
    b.replace("id int", "id bigint"),
    target,
    preserve,
  ).sql;
  assert.match(change, /MODIFY COLUMN/);
  assert.doesNotMatch(change, /ENGINE|COMMENT|COLLATE|KEY_BLOCK_SIZE/);
  assert.match(
    diffSchemas(a, b + " COMMENT='changed'", target, preserve).sql,
    /COMMENT='changed'/,
  );
});

test("preserve database collation differences and reverse only new indexes", () => {
  const current = table("v int");
  const desired = "CREATE TABLE t(v int)";
  assert.throws(
    () =>
      diffSchemas(current, desired, target, {
        ...defaults,
        mysqlTableDefaults: {
          ...defaults.mysqlTableDefaults,
          collation: "utf8mb4_bin",
        },
      }),
    MigrationReviewError,
  );
  const plan = diffSchemas(
    current,
    "CREATE TABLE t(v int,KEY ix(v))",
    target,
    defaults,
  );
  assert.match(plan.rollbackSQL, /DROP INDEX/);
  assert.doesNotMatch(plan.rollbackSQL, /ENGINE|COLLATE/);
  same(
    "CREATE TABLE t(v int) CHARSET=utf8mb4",
    "CREATE TABLE t(v int) COLLATE=utf8mb4_0900_ai_ci",
    defaults,
  );
  same(
    table("v decimal(6,2) default '.50'"),
    table("v decimal(6,2) default 0.5"),
  );
});

test("MySQL generated expressions resolve value as a declared column", () => {
  const generated = (expression) =>
    table(
      "value INT, calculated INT GENERATED ALWAYS AS (" +
        expression +
        ") STORED",
    );
  const stored = generated("(`value` + 1)");
  const result = diffSchemas(stored, generated("value + 1"), target, opts);
  assert.equal(result.sql, "");
  assert.equal(result.identical, true);
  assert.match(
    diffSchemas(stored, generated("value + 2"), target, opts).sql,
    /MODIFY COLUMN/,
  );
  assert.equal(
    diffSchemas(
      generated("abs(`value`)"),
      generated("ABS(value)"),
      target,
      opts,
    ).sql,
    "",
  );
});

test("a quoted column remains distinct from a bare MySQL function", () => {
  const ddl = (expr) =>
    table(
      "`current_date` INT, calculated INT GENERATED ALWAYS AS (" +
        expr +
        ") STORED",
    );
  assert.match(
    diffSchemas(ddl("`current_date`"), ddl("current_date"), target, opts).sql,
    /MODIFY COLUMN/,
  );
});
