export function queryForms(pg) {
  return [
    "exists(table inner_rows)",
    "(select count(*) from inner_rows a left join (inner_rows b join inner_rows c on b.n=c.n) on a.n=b.n)",
    pg
      ? "(select max(d.v) from (inner_rows a join inner_rows b using(n)) as d(v))"
      : "(select count(*) from (inner_rows a,inner_rows b) join inner_rows c on a.n=c.n)",
    "(table inner_rows order by n limit 1)",
    "(select a.* from inner_rows a order by a.n limit 1)",
    "(select count(*) from inner_rows a natural join inner_rows b)",
    "(select count(*) from inner_rows a natural left join inner_rows b)",
    "((select n from inner_rows order by n limit 1) union all select 3 order by 1 limit 1)",
    "(select 1 union (select 2 union select 3 order by 1 limit 1) order by 1 limit 1)",
    "(select n from inner_rows order by n limit 1 for update skip locked)",
    "(select a.n from inner_rows a order by a.n limit 1 for share of a nowait)",
    pg ? "(values (2))" : "(values row(2))",
    pg ? "n in (values (1),(2))" : "n in (values row(1),row(2))",
    pg
      ? "(with xs(n) as (values(1),(2)) select sum(n) from xs)"
      : "(with xs(n) as (values row(1),row(2)) select sum(n) from xs)",
    ...(pg
      ? [
          "(select n from inner_rows order by n offset 1 rows fetch next 1 row only)",
          "(select n from inner_rows order by n fetch first row with ties)",
          "(select n from inner_rows limit all offset 2)",
          "(select n from inner_rows for no key update limit 1)",
          "(select n from inner_rows order by n limit 1 for key share)",
          "(select 1 for read only)",
          "(select count(*) from only (inner_rows) as x tablesample system(100) repeatable (3))",
          "(select count(*) from inner_rows * tablesample bernoulli(100))",
          "array(select count(*) from inner_rows group by distinct grouping sets (n,()) order by 1)",
          "array(select count(*) from inner_rows group by all rollup(n) order by 1)",
          "array(select n from inner_rows order by n offset 1 row limit 2)",
        ]
      : [
          "(select 2 from dual)",
          "(select count(*) from inner_rows use index ())",
          "(select count(*) from inner_rows use key for join (idx_n))",
          "(select count(*) from inner_rows ignore index for order by (idx_n))",
          "(select count(*) from inner_rows force index for group by (idx_n))",
          "(select distinctrow n from inner_rows order by n limit 1)",
          "(select straight_join sql_small_result count(*) from inner_rows a straight_join inner_rows b on a.n=b.n)",
          "(select count(*) from inner_rows a join inner_rows b)",
          "(select count(*) from inner_rows a cross join inner_rows b on a.n=b.n)",
          "(select n from inner_rows order by n limit 1 lock in share mode)",
          "exists(select n from inner_rows group by n with rollup)",
        ]),
  ];
}
