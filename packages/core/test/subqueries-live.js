import { queryForms } from "./query-forms.js";
import assert from "node:assert/strict";
import { connect } from "./live-client.js";
import { parse, generate, validateSchema } from "../dist/index.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:");
const db = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
};
const { sql: run, close } = await connect(id, image);
try {
  const queries = [
    ...queryForms(pg),
    "n in (select n from inner_rows except select 1)",
    "(select 1 intersect all select 1)",
    "n in (select 1 union select 2 intersect select 2)",
    pg
      ? "(select distinct on (n) n from inner_rows order by n desc nulls last limit 1)"
      : "(select 3 except all select 2)",
    "(SELECT 1)",
    "(WITH q AS (SELECT n FROM inner_rows), r(v) AS (SELECT MAX(n) FROM q) SELECT v FROM r)",
    "(WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<3) SELECT SUM(n) FROM seq)",
    "(SELECT MAX(d.n) FROM (SELECT DISTINCT n FROM inner_rows) AS d)",
    "(SELECT MAX(d.v) FROM inner_rows t JOIN LATERAL (SELECT t.n+1 AS v) d ON TRUE)",
    "n IN (WITH q AS (SELECT n FROM inner_rows) SELECT n FROM q)",
    "(SELECT MAX(n) FROM inner_rows)",
    "(SELECT DISTINCT n FROM inner_rows ORDER BY n DESC LIMIT 1 OFFSET 1)",
    "(SELECT COUNT(*) FROM inner_rows a JOIN inner_rows b ON a.n=b.n)",
    "EXISTS (SELECT * FROM inner_rows x WHERE x.n=outer_rows.n)",
    "NOT EXISTS (SELECT 1 FROM inner_rows WHERE n<0)",
    "n IN (SELECT n FROM inner_rows)",
    "n NOT IN (SELECT n FROM inner_rows WHERE n > 1)",
    "n = ANY (SELECT n FROM inner_rows)",
    "n < SOME (SELECT n FROM inner_rows)",
    "n > ALL (SELECT n FROM inner_rows)",
    "n IN (SELECT n FROM inner_rows GROUP BY n HAVING COUNT(*)>1)",
    "(SELECT 3 UNION ALL SELECT 1 ORDER BY 1 LIMIT 1)",
    "n + (SELECT (SELECT 1))",
    pg
      ? "ARRAY(SELECT n FROM inner_rows ORDER BY n)"
      : "(SELECT n FROM inner_rows ORDER BY n LIMIT 1,1)",
  ];
  const generateExpr = (sql) => {
    const generated = generate(
      parse("CREATE TABLE t(n INT,CHECK(" + sql + "))", db),
      db,
    );
    const expr = generated.match(/CHECK \((.*)\)\);$/s)?.[1];
    assert.ok(expr, generated);
    return expr;
  };
  const setup =
    "DROP TABLE IF EXISTS ddl_sub_inner;DROP TABLE IF EXISTS ddl_sub_outer;CREATE TABLE ddl_sub_outer(n int);CREATE TABLE ddl_sub_inner(n int);CREATE INDEX idx_n ON ddl_sub_inner(n);INSERT INTO ddl_sub_outer VALUES(1),(2),(3);INSERT INTO ddl_sub_inner VALUES(1),(2),(2);";
  const rows = (xs) =>
    run(
      ("SELECT " + xs.join(",") + " FROM outer_rows ORDER BY outer_rows.n;")
        .replaceAll("outer_rows", "ddl_sub_outer")
        .replaceAll("inner_rows", "ddl_sub_inner"),
    );
  await run(setup);
  try {
    const before = await rows(queries);
    assert.equal(before.split("\n").length, 3);
    assert.equal(await rows(queries.map(generateExpr)), before);
  } finally {
    await run("DROP TABLE ddl_sub_inner;DROP TABLE ddl_sub_outer;");
  }
  await assert.rejects(
    () => run("SELECT (SELECT 1,2);"),
    (e) => /one column|1 column/i.test(e.stderr),
  );
  const ddls = [
    "CREATE TEMPORARY TABLE no_sub(n int, v int GENERATED ALWAYS AS ((SELECT 1)) STORED)",
    "CREATE TEMPORARY TABLE no_sub(n int, CHECK(n IN (SELECT 1)))",
    "CREATE TEMPORARY TABLE no_sub(n int, CHECK(EXISTS(SELECT 1)))",
    "CREATE TEMPORARY TABLE no_sub(n int DEFAULT ((SELECT 1)))",
  ];
  for (const ddl of ddls) {
    await assert.rejects(
      () => run(ddl + ";"),
      (e) =>
        pg
          ? /cannot use subquery/i.test(e.stderr)
          : /subquery|not allowed|disallowed function|statement is not allowed/i.test(
              e.stderr,
            ),
      ddl,
    );
    const r = validateSchema(ddl, db);
    assert.equal(r.valid, false);
    assert.ok(
      r.diagnostics.some((d) => d.code === "DISALLOWED_SUBQUERY"),
      JSON.stringify(r.diagnostics),
    );
  }
  console.log(
    image,
    queries.length * 3,
    "subquery results matched,",
    ddls.length,
    "invalid DDL contexts rejected",
  );
} finally {
  await close();
}
