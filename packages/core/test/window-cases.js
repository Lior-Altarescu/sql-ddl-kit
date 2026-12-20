import { parse, generate } from "../dist/index.js";
export const columns = { n: "int", k: "int", s: "text" };
export function forms(db) {
  const pg = db.dialect === "postgresql";
  return [
    "count(distinct n)",
    "sum(all n)",
    "count(*) over ()",
    "row_number() over (partition by k order by n)",
    "rank() over (order by k desc,n asc)",
    "sum(n) over (partition by k order by n rows between unbounded preceding and current row)",
    "avg(n) over (order by n range 1 preceding)",
    "max(n) over (order by n rows between 1 following and unbounded following)",
    "min(n) over (order by n rows between 2 preceding and 1 preceding)",
    "lag(n) over (order by n)",
    ...(pg
      ? [
          "count(*) filter (where k=1) over (partition by k)",
          "string_agg(s,',' order by n desc nulls last) filter (where n>1)",
          "percentile_cont(0.5) within group (order by n)",
          "sum(n) over(order by n nulls first groups current row exclude current row)",
          "min(n) over(order by n rows unbounded preceding exclude ties)",
          "min(n) over(order by n rows unbounded preceding exclude group)",
          "min(n) over(order by n rows unbounded preceding exclude no others)",
          ...(db.version === "19"
            ? [
                "lead(n) ignore nulls over (order by n)",
                "first_value(n) respect nulls over (order by n)",
              ]
            : []),
        ]
      : [
          "group_concat(distinct s order by n desc separator ':')",
          "count(distinct n,k)",
          "nth_value(n,1) from first respect nulls over(order by n)",
          "percent_rank() over(order by n)",
        ]),
  ];
}
export function statement(expression, db) {
  const ddl =
    "CREATE TABLE win_probe(n int,k int,s text,v int GENERATED ALWAYS AS (" +
    expression +
    ") stored)";
  const generated = generate(parse(ddl, db), db);
  const sql = generated.split("GENERATED ALWAYS AS (")[1].split(") stored")[0];
  return { ddl, generated, sql };
}
export function invalid(db) {
  const pg = db.dialect === "postgresql";
  return [
    "sum(n) over(range 1 preceding)",
    "sum(n) over(order by n,k range 1 preceding)",
    "sum(n) over(rows n preceding)",
    "sum(n) over(rows -1 preceding)",
    ...(pg
      ? [
          "sum(n) over(groups current row)",
          ...(db.version === "19" ? ["sum(n) ignore nulls over()"] : []),
        ]
      : [
          "row_number(n) over()",
          "rank() over(order by 1)",
          "lag() over()",
          "lead(n,1,n,n) over()",
          "first_value(n,k) over()",
          "nth_value(n) over()",
          "rank() respect nulls over()",
        ]),
  ];
}

export const namedCases = [
  "(select row_number() over win window win as ())",
  "(select sum(2) over (w order by abs(1)) window w as (partition by abs(1)))",
  "(select max(n) over extended from (select 5 n) as t window base as (partition by n), extended as (base order by n rows current row))",
  "(select row_number() over win + (select 2) window win as (order by abs(1)))",
];
export const invalidNames = [
  "(select row_number() over missing)",
  "(select rank() over w window w as (), w as ())",
  "(select rank() over w window w as (missing))",
  "(select max(1) over (missing order by abs(1)))",
];
