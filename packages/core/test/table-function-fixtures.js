import { generate, parse } from "../dist/index.js";
export function cases(pg) {
  return [
    `(select sum(j.idx+j.n+j.found) from json_table('[{"n":2},{"a":3}]', '$[*]' columns(idx for ordinality,n integer path '$.n' default ${pg ? "5" : "'5'"} on empty error on error,found integer exists path '$.n')) as j)`,
    `(select sum(v) from json_table('[{"a":[1,2]},{"a":[3]}]','$[*]' columns(nested path '$.a[*]' columns(v int path '$'))) j)`,
    "(select max(j.v) from json_table('[2,3]','$[*]' columns(v decimal(9,1) path '$')) as j)",
    ...(pg
      ? [
          "(select max(n) from lateral json_table('[{\"n\":9}]' format json, '$[*]' as r columns (n int) error on error) j)",
          "(select max(n) from json_table('[1,2]'::jsonb, '$[*] ? (@ > $x)' passing 1 as x columns(n int path '$') empty on error) j)",
          "(select count(*) from json_table('[1]', '$[*]' columns (nested '$' as r columns (n int path '$', a jsonb format json path '$' with wrapper, b text path '$' omit quotes, flag boolean exists path '$' false on error))) j)",
          "(select sum(n+i) from pg_catalog.generate_series(1,3) with ordinality as x(n,i))",
          "(select max(n) from lateral unnest(array[2,4]) as x(n))",
          "(select sum(x.n+y.m) from generate_series(1,2) x(n) cross join lateral generate_series(1,x.n) y(m))",
          "(select sum(n) from json_to_recordset('[{\"n\":2}]') as x(n integer))",
          "(select sum(n) from json_to_recordset('[{\"n\":2}]') as (n integer))",
          "(select sum(n+m) from rows from(json_to_recordset('[{\"n\":2}]') as (n integer),generate_series(1,1)) as x(n,m))",
        ]
      : [
          "(select max(n) from json_table('[{}]', '$[*]' columns(n integer path '$.n' null on error default '9' on empty)) j)",
          "(select sum(x.n) from (select '[1,2]' as doc) d join json_table(d.doc, '$[*]' columns(n int path '$')) x on true)",
        ]),
  ];
}
export function regenerate(sql, db) {
  const ddl = generate(
    parse("create table t(n int,check(" + sql + "))", db),
    db,
  );
  return ddl.match(/CHECK \((.*)\)\);$/s)[1];
}
export function invalid(pg) {
  return [
    "json_table('[1]', '$[*]' columns(x integer path '$', X integer path '$')) j",
    "json_table('[1]', 1 columns(x integer path '$')) j",
    ...(pg
      ? [
          "json_table('[1]', '$[*]' columns(a for ordinality, b for ordinality)) j",
          "json_table('[1]', '$[*]' as x columns(x integer path '$')) j",
          "json_table('[1]', '$[*]' columns(x integer path '$'))(x)",
        ]
      : [
          "json_table('[1]', '$[*]' columns(x integer path '$' default 1 on empty)) j",
        ]),
  ];
}
