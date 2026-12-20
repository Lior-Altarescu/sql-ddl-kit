export function scopeCases(pg) {
  return [
    "(select * from scope_rows)",
    "(select r.x from scope_rows as r)",
    "(select max(x) from scope_rows where x>1)",
    "(select d.v from (select x as v from scope_rows) d)",
    "(select d.v from (select x from scope_rows) d(v))",
    "(select d.v from scope_rows a join lateral (select a.x as v) d on true)",
    "(select (select a.x) from scope_rows a)",
    "(with q(y) as (select x from scope_rows) select y from q)",
    "(with recursive q(y) as (select 1 union all select y+1 from q where y<3) select y from q limit 1)",
    "(select x from scope_rows a join scope_rows b using(x))",
    "(select x from scope_rows union all select 2)",
    "(select x from scope_rows intersect select 2)",
    "(select x from scope_rows except select 2)",
    "(select x from scope_rows union select x from scope_rows)",
    "(select 1 union select 2)",
    "(select x from scope_rows union select 1.5)",
    pg
      ? "array(select x from scope_rows)"
      : "(select count(*) from scope_rows)",
    pg ? "(select 'a')" : "(select 'a' union select 'b')",
    "(select v from JSON_TABLE('[1]', '$[*]' columns (v int path '$')) as j)",
    "(select n from JSON_TABLE('[1]', '$[*]' columns (n for ordinality)) as j)",
  ];
}
