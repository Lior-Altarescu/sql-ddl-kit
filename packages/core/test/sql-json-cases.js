export function cases(pg) {
  const common = [
    [
      "JSON_VALUE(j,'$.n' RETURNING DECIMAL(8,2) DEFAULT -1 ON EMPTY NULL ON ERROR)",
      "decimal(8,2)",
      pg ? "numeric" : "decimal",
    ],
    [
      "json_value(j,'$.n' ERROR ON ERROR)",
      pg ? "text" : "varchar(512)",
      pg ? "text" : "varchar",
    ],
    [
      "json_value(j,'$.n' NULL ON EMPTY)",
      pg ? "text" : "varchar(512)",
      pg ? "text" : "varchar",
    ],
  ];
  return common.concat(
    pg
      ? [
          [
            "json_value(j,'$.n' returning integer default 1+2 on empty error on error)",
            "integer",
            "integer",
          ],
          [
            "json_exists(j,'$.n ? (@ > $v)' passing n as v false on error)",
            "boolean",
            "boolean",
          ],
          ["json_query(j,'$.n' WITH WRAPPER KEEP QUOTES)", "jsonb", "jsonb"],
          ["json_exists(j,'$.n' unknown on error)", "boolean", "boolean"],
          [
            "json_object('n' value n,'j':j absent on null with unique keys returning jsonb)",
            "jsonb",
            "jsonb",
          ],
          ["json_array(n,j null on null)", "json", "json"],
          ["json_scalar(n)", "json", "json"],
          ["json_serialize(j returning text)", "text", "text"],
          [
            "json_query(j,'$.n' with conditional array wrapper empty array on empty)",
            "jsonb",
            "jsonb",
          ],
          [
            "json_query(j,'$.n' returning text without wrapper omit quotes on scalar string null on empty)",
            "text",
            "text",
          ],
          [
            "json_query(j,'$.n' with unconditional wrapper empty object on empty)",
            "jsonb",
            "jsonb",
          ],
        ]
      : [
          [
            "json_value(j,'$.n' returning unsigned default 0 on empty)",
            "bigint unsigned",
            "bigint",
          ],
          [
            "json_value(j,'$.n' returning signed integer default -10 on empty)",
            "bigint",
            "bigint",
          ],
          [
            "json_value(j,'$.n' returning char(20) default 'none' on empty)",
            "varchar(20)",
            "varchar",
          ],
        ],
  );
}
export function rejected(pg) {
  return [
    "json_value(j,'$.n' null on error null on empty)",
    "json_value(j,'$.n' null on empty null on empty)",
    ...(pg
      ? [
          "json_exists(j,'$.n' NULL ON ERROR)",
          "json_object(key 'x' value n)",
          "json_query(j,'$.n' WITH WRAPPER OMIT QUOTES)",
          "json_query(j,'$.n' WITH CONDITIONAL WRAPPER OMIT QUOTES)",
          "json_value(j,'$.n' returning int default n on empty)",
          "json_value(j,'$.n' returning int default abs(n) on empty)",
          "json_value(j,'$.n' returning int default 'abc' on empty)",
          "json_value(j,'$.n' returning text format json)",
          "json_value(j format json encoding abc,'$.n')",
        ]
      : [
          "json_value(j,n)",
          "json_value(j,'$.n' returning int)",
          "json_value(j,'$.n' default n on error)",
          "json_value(j,'$.n' default -n on empty)",
          "json_value(j,'$.n' default 1+2 on empty)",
        ]),
  ];
}
export function ddl(pg, expr, dt) {
  return (
    "CREATE TABLE exprjson(j " +
    (pg ? "jsonb" : "json") +
    ", n integer, x " +
    dt +
    " GENERATED ALWAYS AS (" +
    expr +
    ") STORED)"
  );
}
