import assert from "node:assert/strict";
import { connect } from "./live-client.js";
import { inferExpression } from "../dist/index.js";
import { scopeCases } from "./scope-cases.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:");
const db = {
  dialect: pg ? "postgresql" : "mysql",
  version: image.split(":")[1],
};
const { sql: run, close } = await connect(id, image);
try {
  const queries = scopeCases(pg);
  const setup = "create table scope_rows(x int);";
  const view =
    "create view scope_types as select " +
    queries.map((q, i) => q + " as v" + i).join(",") +
    ";";
  const read = pg
    ? "select format_type(atttypid,null) from pg_attribute where attrelid='scope_types'::regclass and attnum>0 order by attnum;"
    : "select data_type from information_schema.columns where table_schema=database() and table_name='scope_types' order by ordinal_position;";
  try {
    const types = (await run(setup + view + read)).split("\n");
    const results = queries.map((q) =>
      inferExpression(q, db, { tables: { scope_rows: { x: "int" } } }),
    );

    assert.deepEqual(
      results.map((r) => r.type),
      types,
    );
    assert.ok(results.every((r) => r.valid === true));
    console.log(image, queries.length, "scoped result types matched");
  } finally {
    await run(
      "drop view if exists scope_types;drop table if exists scope_rows;",
    );
  }
} finally {
  await close();
}
