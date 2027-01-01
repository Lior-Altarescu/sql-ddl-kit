import test from "node:test";
import assert from "node:assert/strict";
import { diffSchemas, MigrationReviewError } from "../dist/index.js";

for (const version of ["8.4", "9.7", "26.7", "26.10"]) {
  const target = { dialect: "mysql", version };
  const diff = (a, b, opts) => diffSchemas(a, b, target, opts).sql;
  test(version + " binds actual columns in MySQL expressions", () => {
    for (const name of ["user", "value", "amount"]) {
      const ddl = (ref) =>
        "CREATE TABLE t(" +
        name +
        " INT, n INT AS (abs(" +
        ref +
        ") + 1) STORED,CHECK (" +
        ref +
        " > 0), KEY ix ((abs(" +
        ref +
        "))));";
      const current = ddl("`" + name + "`");
      assert.equal(diff(current, ddl(name)), "");
      assert.equal(diff(current, ddl(name.toUpperCase())), "");
      assert.match(
        diff(current, ddl(name).replace("+ 1", "+ 2")),
        /MODIFY COLUMN/,
      );
    }
  });
  test(
    version +
      " matches MySQL-assigned foreign key symbols and their supporting keys",
    () => {
      const parent = "CREATE TABLE p(a INT,b INT,PRIMARY KEY(a,b));";
      const child = "CREATE TABLE c(x INT,y INT,";
      const fk = "FOREIGN KEY(x,y) REFERENCES p(a,b)";
      const current =
        parent + child + "KEY x(x,y),CONSTRAINT c_ibfk_1 " + fk + ");";
      const desired = parent + child + fk + ");";
      assert.equal(diff(current, desired), "");
      assert.equal(
        diff(current.slice(parent.length), desired.slice(parent.length), {
          referenceSchema: parent,
        }),
        "",
      );
      const changed = diff(
        current,
        desired.replace(
          "REFERENCES p(a,b));",
          "REFERENCES p(a,b) ON DELETE CASCADE);",
        ),
      );
      const atomic = diff(
        current,
        desired.replace(
          "REFERENCES p(a,b));",
          "REFERENCES p(a,b) ON DELETE CASCADE);",
        ),
        { combineCompatibleAlters: true },
      );
      assert.equal(changed, atomic);
      assert.match(atomic, /DROP FOREIGN KEY [^;]+, ADD FOREIGN KEY/);
      assert.match(changed, /ON DELETE CASCADE/);
      assert.doesNotMatch(changed, /DROP INDEX/);
      assert.throws(
        () => diff(current, desired.replaceAll(" INT", " BIGINT")),
        MigrationReviewError,
      );
    },
  );
  test(
    version +
      " preserves live counters and compares requested seeds without rounding",
    () => {
      const ddl =
        "CREATE TABLE t(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY)";
      const seed = (n) => ddl + " AUTO_INCREMENT=" + n + ";";
      const old = seed("9007199254740993");
      assert.equal(diff(old, ddl + ";"), "");
      assert.equal(
        diff(old, seed("9007199254740992"), {
          mysqlAutoIncrement: "increaseOnly",
        }),
        "",
      );
      assert.throws(
        () => diff(old, seed("9007199254740992")),
        MigrationReviewError,
      );
      assert.match(diff(old, seed("9007199254740994")), /9007199254740994/);
      assert.throws(
        () => diff(old, ddl + ";", { mysqlAutoIncrement: "requireReview" }),
        MigrationReviewError,
      );
    },
  );
}

test("counter policies apply only to existing tables", () => {
  const t = { dialect: "mysql", version: "8.4" };
  const raw = "CREATE TABLE t(id INT PRIMARY KEY AUTO_INCREMENT)";
  const seed = raw + " AUTO_INCREMENT=25;";
  const options = { mysqlAutoIncrement: "ignore" };
  assert.equal(diffSchemas(raw + ";", seed, t, options).sql, "");
  assert.equal(diffSchemas(seed, raw + ";", t, options).sql, "");
  assert.match(diffSchemas("", seed, t, options).sql, /AUTO_INCREMENT=25/);
  assert.throws(
    () => diffSchemas(seed, seed, t, { mysqlAutoIncrement: "invalid" }),
    TypeError,
  );
});

test("MySQL stored widths, clocks and foreign key action order", () => {
  const t = { dialect: "mysql", version: "8.4" };
  const ddl = (field) => "CREATE TABLE t(v " + field + ");";
  for (const [a, b] of [
    ["INT(11)", "INT"],
    ["DATETIME DEFAULT CURRENT_TIMESTAMP", "DATETIME DEFAULT now()"],
    [
      "TIMESTAMP DEFAULT CURRENT_TIMESTAMP(0) ON UPDATE CURRENT_TIMESTAMP()",
      "TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP",
    ],
  ])
    assert.equal(diffSchemas(ddl(a), ddl(b), t).sql, "");
  for (const [a, b] of [
    ["TINYINT(1)", "TINYINT"],
    ["INT(6) ZEROFILL", "INT(8) ZEROFILL"],
    [
      "TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3)",
      "TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6)",
    ],
  ])
    assert.match(diffSchemas(ddl(a), ddl(b), t).sql, /MODIFY COLUMN/);
  const fk =
    "CREATE TABLE p(id INT PRIMARY KEY);CREATE TABLE c(pid INT,FOREIGN KEY(pid) REFERENCES p(id) ";
  assert.equal(
    diffSchemas(
      fk + "ON DELETE CASCADE);",
      fk + "ON UPDATE NO ACTION ON DELETE CASCADE);",
      t,
    ).sql,
    "",
  );
});

test("an omitted server-style invisible identity needs explicit review", () => {
  const target = { dialect: "mysql", version: "8.4" };
  const current =
    "CREATE TABLE t(my_row_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT /*!80023 INVISIBLE */,v INT,PRIMARY KEY(my_row_id));";
  assert.throws(
    () => diffSchemas(current, "CREATE TABLE t(v INT);", target),
    /invisible primary key/,
  );
  assert.match(
    diffSchemas(current, current.replace("v INT", "v BIGINT"), target).sql,
    /MODIFY COLUMN/,
  );
});

test("keep an existing plain supporting KEY even when its name differs from the FK", () => {
  const target = { dialect: "mysql", version: "8.4" };
  const desired =
    "CREATE TABLE p(id INT PRIMARY KEY);CREATE TABLE c(x INT,v INT,CONSTRAINT fk FOREIGN KEY(x) REFERENCES p(id));";
  const old = (key) => desired.replace("CONSTRAINT", key + ",CONSTRAINT");
  assert.equal(diffSchemas(old("KEY existing(x)"), desired, target).sql, "");
  assert.throws(
    () => diffSchemas(old("UNIQUE KEY existing(x)"), desired, target),
    /supporting index/,
  );
  assert.match(
    diffSchemas(old("KEY extra(v)"), desired, target).sql,
    /DROP INDEX/,
  );
});

test("a bare UTC clock is distinct from its namesake column", () => {
  const t = { dialect: "mysql", version: "8.4" };
  const ddl = "CREATE TABLE t(`utc_date` INT,n INT AS (`utc_date` + 1));";
  assert.throws(
    () => diffSchemas(ddl, ddl.replace("AS (`utc_date`", "AS (utc_date"), t),
    MigrationReviewError,
  );
});
