import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generate,
  parse,
  SqlSyntaxError,
  validateSchema,
} from "../dist/index.js";

const mysql = { dialect: "mysql" };

test("MySQL requires a single generation clause before column attributes", () => {
  for (const [attributes, clause] of [
    ["AS (x) ", "AS (x+1)"],
    ["GENERATED ALWAYS AS (x) STORED ", "GENERATED ALWAYS AS (x+1)"],
    ["NOT NULL ", "AS (x)"],
    ["NULL ", "GENERATED ALWAYS AS (x)"],
    ["COMMENT 'note' ", "AS (x)"],
    ["UNIQUE ", "AS (x)"],
    ["CHECK (y>0) ", "AS (x)"],
    ["DEFAULT 1 ", "AS (x)"],
    ["AUTO_INCREMENT ", "AS (x)"],
    ["CONSTRAINT named ", "AS (x)"],
  ]) {
    const prefix = "CREATE TABLE t (x INT,\n y INT " + attributes;
    assert.throws(
      () => parse(prefix + clause + ")", mysql),
      (e) =>
        e instanceof SqlSyntaxError &&
        e.position.offset === prefix.length &&
        /immediately follow the data type/.test(e.message),
      attributes + clause,
    );
  }
  assert.throws(
    () => parse("ALTER TABLE t ADD y INT NOT NULL AS (x)", mysql),
    SqlSyntaxError,
  );
});

test("MySQL generated columns reject ON UPDATE at the offending attribute", () => {
  for (const storage of ["", " VIRTUAL", " STORED"]) {
    const clause = "ON UPDATE CURRENT_TIMESTAMP";
    const sql = `CREATE TABLE t(x TIMESTAMP, y TIMESTAMP AS (x)${storage} ${clause})`;
    const result = validateSchema(sql, mysql);
    assert.equal(result.valid, false);
    const d = result.diagnostics.find((d) => d.code === "GENERATED_ON_UPDATE");
    assert.equal(d.column, "y");
    assert.equal(sql.slice(d.start.offset, d.end.offset), clause);
  }
});

test("MySQL allows attributes after generation and regular updates on other columns", () => {
  const sql = `CREATE TABLE t (
    x INT, y INT AS (x+1) VIRTUAL NOT NULL COMMENT 'derived' UNIQUE,
    z INT GENERATED ALWAYS AS (x+2) STORED CONSTRAINT positive CHECK (z > 0),
    updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`;
  assert.equal(validateSchema(sql, mysql).valid, true);
});

test("MySQL round-trips visible and invisible generated columns with collations", () => {
  const sql = `CREATE TABLE t (
    x VARCHAR(24), y VARCHAR(24) AS (x) STORED COLLATE 'utf8mb4_bin' /*!80023 INVISIBLE */,
    z VARCHAR(24) AS (x) VIRTUAL VISIBLE NOT NULL,
    sample INT INVISIBLE VISIBLE
  )`;
  const ast = parse(sql, mysql);
  const [x, y, z, sample] = ast[0].columns;
  assert.equal(x.visibility, undefined);
  assert.equal(y.visibility, "invisible");
  assert.equal(z.visibility, "visible");
  assert.equal(sample.visibility, "visible");
  assert.deepEqual(y.dataType.modifiers, ["COLLATE 'utf8mb4_bin'"]);
  const output = generate(ast, mysql);
  assert.equal(generate(parse(output, mysql), mysql), output);
  assert.equal(validateSchema(output, mysql).valid, true);
  const duplicate = validateSchema(
    "CREATE TABLE t(x VARCHAR(4) COLLATE utf8mb4_bin NOT NULL COLLATE utf8mb4_bin)",
    mysql,
  );
  assert.equal(duplicate.diagnostics[0].code, "DUPLICATE_CHARACTER_ATTRIBUTE");
  assert.throws(
    () =>
      parse("CREATE TABLE t(x INT INVISIBLE, y INT INVISIBLE AS (x))", mysql),
    /immediately follow the data type/,
  );
  assert.throws(
    () => parse("CREATE TABLE t(x INT INVISIBLE)", { dialect: "postgresql" }),
    SqlSyntaxError,
  );
});

test("MySQL SHOW CREATE visibility guard permits only the exact attribute", () => {
  for (const body of [
    "80023 INVISIBLE UNIQUE",
    "99999 INVISIBLE",
    "80023 INVISIBLE; DROP TABLE t",
  ]) {
    assert.throws(
      () => parse(`CREATE TABLE t(x INT, y INT /*!${body} */)`, mysql),
      /Unsupported executable comment/,
    );
  }
});
