import assert from "node:assert/strict";
import { connect } from "./live-client.js";
const [id, image] = process.argv.slice(2);
const pg = image.startsWith("postgres:");
const { sql, close } = await connect(id, image);
try {
  const session = pg ? "select pg_backend_pid()" : "select connection_id()";
  const first = await sql(session);
  assert.match(first, /^\d+$/);
  const insert =
    "create temporary table kit_probe(v int);insert into kit_probe values(7);";
  const sample =
    insert +
    "select v as x, NULL as x, '🐘', 9007199254740993 from kit_probe;select 8 as x;";
  const expected = (pg ? "7||🐘|" : "7\tNULL\t🐘\t") + "9007199254740993\n8";
  assert.equal(await sql(sample), expected);
  await assert.rejects(
    sql(insert + "select absent_field from kit_probe;"),
    (err) => err.isSqlError && /absent_field/.test(err.stderr),
  );
  assert.deepEqual(await Promise.all([sql(sample), sql(sample)]), [
    expected,
    expected,
  ]);
  const current = pg ? "select current_database()" : "select database()";
  const database = await sql(current);
  await sql(pg ? "begin;set search_path=pg_catalog" : "use information_schema");
  assert.equal(await sql(current), database);
  if (process.env.KIT_SOCKET_DIR) assert.equal(await sql(session), first);
  console.log(
    image,
    "live client result formatting, session reuse and reset verified",
  );
} finally {
  await close();
}
