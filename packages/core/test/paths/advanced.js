import { crc32 } from "node:zlib";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildSchema,
  validateSchema,
  parseExpression,
  generate,
  parse,
} from "../../dist/index.js";
export function advanced(sql, target, image) {
  const pg = target.dialect === "postgresql";
  const data =
    '{"nums":[2,4,8,16],"name":"Ada","items":[{"price":3},{"price":7}]}';
  const key = pg ? "j ->> k" : "JSON_UNQUOTE(JSON_EXTRACT(j, CONCAT('$.', k)))";
  const funcs = [
    [
      "label",
      "VARCHAR(80)",
      `UPPER(REPLACE(COALESCE(${key}, 'none'), 'd', 'x'))`,
      "AXA",
    ],
    ["amount", "INT", "ROUND(ABS(n) * 1.5)", "6"],
    [
      "checksum",
      "VARCHAR(64)",
      pg ? `MD5(LOWER(${key}))` : `CRC32(LOWER(${key}))`,
      pg ? createHash("md5").update("ada").digest("hex") : String(crc32("ada")),
    ],
    [
      "total",
      "INT",
      pg ? "jsonb_array_length(j -> 'nums')" : "JSON_LENGTH(j,'$.nums')",
      "4",
    ],
    [
      "suffix",
      "VARCHAR(20)",
      pg ? "substring(j ->> 'name', 2, 2)" : "SUBSTRING(j ->> '$.name', 2, 2)",
      "da",
    ],
    [
      "value_at",
      "INT",
      pg
        ? "(j -> 'nums' ->> (ABS(n) - 2))::int"
        : "JSON_UNQUOTE(JSON_EXTRACT(j, CONCAT('$.nums[', ABS(n)-2, ']')))",
      "8",
    ],
  ];
  const ddl = `CREATE TABLE metrics(j ${pg ? "JSONB" : "JSON"}, k VARCHAR(20), n INT, ${funcs.map(([col, type, expr]) => col + " " + type + " GENERATED ALWAYS AS (" + expr + ") STORED").join(", ")}); CREATE INDEX by_label ON metrics(label);`;
  const db = buildSchema(ddl, target),
    g = db.dependencyGraph;
  const query = (expr) => "SELECT " + expr + " FROM metrics;";
  const actual = sql(
    generate(parse(ddl, target), target) +
      ` INSERT INTO metrics(j,k,n) VALUES ('${data}','name',-4);` +
      query(funcs.map((f) => f[0]).join(",")),
  );
  assert.deepEqual(
    actual.split(pg ? "|" : "\t"),
    funcs.map((f) => f[3]),
  );
  const cases = pg
    ? [
        ["$.nums[1 to last - 1]", [4, 8]],
        ["$.nums[0, 2 to last]", [2, 8, 16]],
        ["$.nums[1 + 1] * 3 + 1", [25]],
        ["$.items[*] ? (@.price * 2 >= $min && @.price < 10).price", [7]],
        ["$.items[*] ? (exists(@.price) && !(@.price == 3)).price", [7]],
        ['$.name ? (@ like_regex "^a" flag "i")', ["Ada"]],
        ["$.nums[*] ? (@ % 4 == 0)", [4, 8, 16]],
      ]
    : [
        ["$.nums[1 to last - 1]", [4, 8]],
        ["$.nums[last-2 to last]", [4, 8, 16]],
      ];
  for (const [raw, want] of cases) {
    const expr = pg
      ? `jsonb_path_query_array(j, '${raw}', '{"min":10}')`
      : `JSON_EXTRACT(j,'${raw}')`;
    assert.deepEqual(JSON.parse(sql(query(expr))), want, raw);
    assert.equal(parseExpression(expr, target).jsonPaths?.[0].raw, raw);
  }
  if (!pg) {
    const md5 =
      "CREATE TABLE md5_test(j VARCHAR(30), x CHAR(32) GENERATED ALWAYS AS (MD5(j)) STORED);";
    if (target.version === "8.4") sql(md5);
    else
      assert.throws(
        () => sql(md5),
        (e) => /disallowed function|not allowed/i.test(e.stderr),
      );
    for (const raw of ["$.nums[*] ? (@ > 3)", "$.nums[1 + 1]"])
      assert.throws(
        () => sql(query("JSON_EXTRACT(j,'" + raw + "')")),
        (e) => /3143|Invalid JSON path/.test(e.stderr),
      );
    const conditional =
      "IF(JSON_EXTRACT(j,'$.nums[1]') > 3, JSON_EXTRACT(j,'$.nums[1]') * 2, 0)";
    assert.equal(
      parseExpression(conditional, target).args[0].left.jsonPaths[0].segments[2]
        .index,
      1,
    );
    assert.equal(sql(query(conditional)), "8");
  }
  const prepared = pg
    ? `PREPARE dyn(jsonpath) AS SELECT jsonb_path_query_first(j,$1) FROM metrics; EXECUTE dyn('$.nums[2]');`
    : `PREPARE dyn FROM 'SELECT JSON_EXTRACT(j, ?) FROM metrics'; SET @p='$.nums[2]'; EXECUTE dyn USING @p;`;
  assert.equal(sql(prepared), "8");
  assert.throws(
    () =>
      sql(
        "CREATE TABLE invalid_generated(n INT, x DOUBLE PRECISION GENERATED ALWAYS AS (" +
          (pg ? "random()" : "RAND()") +
          ") STORED);",
      ),
    (e) => /immutable|disallowed function|not allowed/i.test(e.stderr),
  );
  assert.equal(
    sql("UPDATE metrics SET k='missing', n=-3;" + query("label,value_at")),
    pg ? "NONE|4" : "NONE\t4",
  );
  {
    for (const col of ["label", "checksum", "value_at"]) {
      const deps = g.dependenciesOf(g.column("metrics", col).id);
      assert.ok(deps.some((n) => n.kind === "DynamicJsonPath"));
      assert.ok(deps.some((n) => n.name === (col === "value_at" ? "n" : "k")));
    }
    assert.ok(
      g
        .dependentsOf(g.column("metrics", "k").id)
        .some((n) => n.name === "by_label"),
    );
  }
  console.log(
    "Passed advanced paths, parameters and six generated expressions on",
    image,
  );
}

export async function functions(sql, target, image) {
  const pg = target.dialect === "postgresql";
  const common = [
    ["CHAR_LENGTH(s)", 3],
    ["GREATEST(n, 5)", 5],
    ["NULLIF(n, 0)", 3],
    ["EXTRACT(YEAR FROM d)", 2024],
    ["CONCAT(LOWER(s), 'x')", "adax"],
  ];
  const expressions = [
    ...common,
    ...(pg
      ? [
          "md5(s)",
          "encode(sha224(b),'hex')",
          "encode(sha256(b),'hex')",
          "encode(sha384(b),'hex')",
          "encode(sha512(b),'hex')",
          "encode(digest(s,'sha1'),'hex')",
          "encode(hmac(s,'key','sha256'),'hex')",
          "date_part('month',d::timestamp)",
          "reverse(s)",
          "power(n,2)",
        ]
      : [
          "MD5(s)",
          "SHA(s)",
          "SHA1(s)",
          "SHA2(s,224)",
          "SHA2(s,256)",
          "SHA2(s,384)",
          "SHA2(s,512)",
          "CRC32(s)",
          "HEX(s)",
          "TO_BASE64(s)",
          "YEAR(d)",
          "REVERSE(s)",
          "POWER(n,2)",
        ]
    ).map((expr) => [expr]),
  ];
  const results = [],
    batch = [],
    expected = [];
  for (const [i, [expr, want]] of expressions.entries()) {
    const name = "fn_" + i;
    const ddl = `CREATE TABLE ${name}(s VARCHAR(12),n INT,d DATE,b ${pg ? "BYTEA" : "VARBINARY(12)"},result VARCHAR(256) GENERATED ALWAYS AS (${expr}) STORED);`;
    const schema = buildSchema(ddl, target),
      graph = schema.dependencyGraph;
    const refs = graph
      .dependenciesOf(graph.column(name, "result").id)
      .filter((n) => n.kind === "Column");
    assert.equal(refs.length, 1, expr);
    const rendered = generate(parse(ddl, target), target);
    const rejected = pg
      ? expr.startsWith("CONCAT(")
      : target.version !== "8.4" && /^(MD5|SHA1?)\(/.test(expr);
    assert.equal(
      validateSchema(ddl, pg ? { ...target, extensions: ["pgcrypto"] } : target)
        .valid,
      !rejected,
      expr,
    );
    results.push((rejected ? "-" : "+") + expr);
    if (rejected) {
      await assert.rejects(
        async () => sql(rendered),
        (e) => /immutable|disallowed function|not allowed/i.test(e.stderr),
      );
      continue;
    }
    batch.push(
      rendered,
      `INSERT INTO ${name}(s,n,d,b) VALUES ('Ada',3,'2024-03-01','Ada');SELECT result, ${expr} FROM ${name};`,
    );
    expected.push([expr, want]);
  }
  const rows = (await sql(batch.join("\n"))).split("\n");
  assert.equal(rows.length, expected.length);
  for (const [i, [expr, want]] of expected.entries()) {
    const [result, direct] = rows[i].split(pg ? "|" : "\t");
    assert.equal(result, direct, expr);
    if (want !== undefined) assert.equal(result, String(want), expr);
  }
  console.log("Matrix", image, results.join(" | "));
}
