import { parse, generate } from "../dist/index.js";
const base =
  "WITH RECURSIVE walk(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM walk WHERE n<3)";
const query = (clause, column = "sum(n)") =>
  "(" + base + " " + clause + " SELECT " + column + " FROM walk)";
export const traversals = [
  "(WITH RECURSIVE walk(n) AS (VALUES (1) UNION ALL (SELECT n+1 FROM walk WHERE n<3)) CYCLE n SET flag USING path SELECT sum(n) FROM walk)",
  query('SEARCH DEPTH FIRST BY n SET "Order"', 'max(array_length("Order",1))'),
  query("SEARCH BREADTH FIRST BY n SET seq", "count(seq)"),
  query("CYCLE n SET marked USING path", "max(array_length(path,1))"),
  query(
    "SEARCH BREADTH FIRST BY n SET seq CYCLE n SET marked TO 'yes' DEFAULT 'no' USING path",
    "min(marked)",
  ),
  "(WITH RECURSIVE walk AS (SELECT 1 AS n, 2 AS m UNION ALL SELECT m,n FROM walk) CYCLE n,m SET flag TO 1 DEFAULT 0 USING path SELECT sum(flag) FROM walk)",
  "(WITH RECURSIVE walk AS (SELECT x FROM (SELECT 1 AS x) a UNION ALL SELECT x+1 FROM walk WHERE x<2) SEARCH DEPTH FIRST BY x SET seq, res AS (SELECT sum(x) AS v FROM walk) SELECT v FROM res)",
  "(WITH RECURSIVE walk AS (SELECT * FROM (SELECT 1 AS n) seed UNION ALL SELECT n+1 FROM walk WHERE n<3) CYCLE n SET mark USING path SELECT sum(n) FROM walk)",
];
export const invalid = [
  traversals[2].replace("FROM walk WHERE", "FROM pg_class WHERE"),
  traversals[2].replace("FROM walk WHERE", "FROM public.walk WHERE"),
  traversals[2].replace("n+1 FROM walk WHERE n<3", "2"),
  query("SEARCH FIRST BY n SET seq"),
  query("SEARCH DEPTH FIRST BY n,n SET seq"),
  query("SEARCH DEPTH FIRST BY n SET n"),
  query("CYCLE x SET flag USING path"),
  query("CYCLE n SET flag USING flag"),
  query("CYCLE n SET flag TO (1) DEFAULT 0 USING path"),
  query("CYCLE n SET flag TO n DEFAULT 0 USING path"),
  query("CYCLE n SET flag TO 1 USING path"),
  query("SEARCH DEPTH FIRST BY n SET seq CYCLE n SET flag USING seq"),
  traversals[2].replace("RECURSIVE ", ""),
  "(WITH RECURSIVE walk(n) AS (SELECT 1) CYCLE n SET flag USING path SELECT n FROM walk)",
  traversals[2].replace("UNION", "EXCEPT"),
];
export function render(sql, db) {
  return generate(
    parse("CREATE TABLE t(n int, CHECK(" + sql + " IS NOT NULL))", db),
    db,
  ).match(/CHECK \((.*)\)\);$/s)[1];
}
