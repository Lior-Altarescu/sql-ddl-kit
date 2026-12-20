import assert from "node:assert/strict";
import { connect } from "../live-client.js";
import { validateSchema, getFunctions } from "../../dist/index.js";
import { functions } from "../paths/advanced.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:");
const target = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
  ...(pg ? { extensions: ["pgcrypto", "vector"] } : {}),
};
const { sql, close } = await connect(id, image);
try {
  const all = getFunctions(target);
  if (pg) {
    const actual = (
      await sql(
        `SELECT p.proname,p.provolatile,p.prokind,p.proretset::int,format_type(p.prorettype,null),coalesce(e.extname,''),array_to_string(ARRAY(SELECT format_type(a,null) FROM unnest(p.proargtypes) a),';') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace LEFT JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e' LEFT JOIN pg_extension e ON e.oid=d.refobjid WHERE n.nspname='pg_catalog' OR e.oid IS NOT NULL;`,
      )
    )
      .split("\n")
      .sort();
    const entries = all.filter((f) => f.parameters);
    assert.deepEqual(
      entries
        .map((f) =>
          [
            f.name,
            f.volatility[0],
            f.kind === "scalar" ? "f" : f.kind[0],
            +f.returnsSet,
            f.returns,
            f.extension ?? "",
            f.parameters.join(";"),
          ].join("|"),
        )
        .sort(),
      actual,
    );
    for (const f of entries)
      assert.equal(
        f.generated === "allowed",
        f.kind === "scalar" && !f.returnsSet && f.volatility === "immutable",
      );
    console.log(image, actual.length, "pg_proc signatures matched");
  }
  const cases = pg
    ? [
        ["count(*)", "bigint"],
        ["random()", "double precision"],
        ["now()", "timestamptz"],
        ["current_date", "date"],
        ["lower(s)", "text"],
        ["lower(n)", "text"],
        ["abs(s)", "integer"],
        ["to_tsvector(s)", "tsvector"],
        ["to_tsvector('english'::regconfig,s)", "tsvector"],
        ["date_part('year',ts)", "double precision"],
        ["date_part('year',tz)", "double precision"],
        ["jsonb_path_query_first(j,'$.x')", "jsonb"],
        ["jsonb_path_query(j,'$.x')", "jsonb"],
        ["jsonb_path_query_first_tz(j,'$.x')", "jsonb"],
        ["jsonb_extract_path_text(j,'x','y')", "text"],
        ["sum(n)", "bigint"],
        ["pg_catalog.random()", "float8"],
        ["digest(s,'sha256')", "bytea"],
        ["digest(s,'sha256')", "bytea", "virtual"],
        ["vector_dims(v)", "integer"],
        ["vector_dims(v)", "integer", "virtual"],
        ["sha256(s)", "bytea"],
        ["lower(s,s)", "text"],
        ["coalesce(s,'x')", "text"],
      ]
    : [
        ["count(*)", "bigint"],
        ...(target.version === "8.4" ? [] : [["vector_dim(v)", "int"]]),
        ["RAND()", "double"],
        ["CURRENT_TIMESTAMP", "datetime"],
        ["lower(s)", "text"],
        ["uuid()", "varchar(50)"],
        ["ABS(n,n)", "int"],
        ["json_set(j,'$.a',n)", "json"],
        ["json_set(j,'$.a')", "json"],
        ["SHA2(LOWER(s),256)", "char(64)", "virtual"],
        ["SHA2(s)", "text"],
        ["json_value(j,'$.x')", "text"],
        ["sum(n)", "bigint"],
        ["concat(s,uuid())", "text"],
        ["VECTOR_DIM(STRING_TO_VECTOR(s))", "int"],
        ["vector_to_string(string_to_vector(s))", "text"],
      ];
  const base = pg
    ? "s text,n integer,j jsonb,ts timestamp,tz timestamptz,v vector(3)"
    : "s varchar(50),n int,j json" +
      (target.version === "8.4" ? "" : ",v vector(3)");
  const errors = [];
  for (const [i, [expr, type, storage = "stored"]] of cases.entries()) {
    const ddl = `CREATE TEMPORARY TABLE sem_${i}(${base}, val ${type} GENERATED ALWAYS AS (${expr}) ${storage});`;
    const result = validateSchema(ddl, target);
    let actual = true,
      reason;
    try {
      await sql(ddl);
    } catch (e) {
      if (!e.isSqlError) throw e;
      actual = false;
      reason = e.stderr;
    }
    if (actual !== result.valid)
      errors.push({ expr, storage, actual, reason, result });
  }
  assert.deepEqual(errors, []);
  console.log(image, cases.length, "generated-column decisions matched");
  await functions(sql, target, image);
} finally {
  await close();
}
