import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  postgresCatalogSQL,
  postgresTarget,
  parse,
  generate,
  validateSchema,
  SqlSyntaxError,
} from "../dist/index.js";
const [id, image] = process.argv.slice(2);
const sql = (input) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      "psql",
      "-U",
      "postgres",
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input, encoding: "utf8", stdio: "pipe", maxBuffer: 32 * 1024 * 1024 },
  ).trim();
const target = postgresTarget(JSON.parse(sql(postgresCatalogSQL)));
assert.ok(target.extensions.includes("postgis"));
const ddl = `CREATE TABLE places(id bigint PRIMARY KEY,pos geometry(Point,4326) NOT NULL,longitude double precision GENERATED ALWAYS AS (ST_X(pos)) STORED);
CREATE INDEX places_gist ON places USING gist(pos);
ALTER TABLE places ADD COLUMN area geography(Polygon,4326);`;
const report = validateSchema(ddl, target);
assert.equal(report.valid, true, JSON.stringify(report.diagnostics));
for (const statement of [ddl, generate(parse(ddl, target), target)]) {
  const row = sql(
    "BEGIN;" +
      statement +
      `
 INSERT INTO places(id,pos) VALUES(1,ST_SetSRID(ST_Point(34.8,32.1),4326));
 SELECT longitude,ST_SRID(pos),ST_Intersects(pos,ST_MakeEnvelope(34,32,35,33,4326)),to_regclass('places_gist') IS NOT NULL FROM places;
 SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='places'::regclass AND attnum>0 ORDER BY attnum;
 ROLLBACK;`,
  );
  assert.equal(
    row,
    "34.8|4326|t|t\nbigint\ngeometry(Point,4326)\ndouble precision\ngeography(Polygon,4326)",
  );
}
const cases = [
  "geometry",
  "geometry(Point,4326)",
  "geometry(LineStringZ,3857)",
  "geometry(PolygonM,0)",
  "geometry(PointZM,-1)",
  "geometry(GeometryCollection,4326)",
  "geometry(CircularString,4326)",
  "geometry(Point,4326,1)",
  "geometry(Planet,4326)",
  "geometry(Point,2147483648)",
  "geography(Point,3857)",
  "geography(Point,32633)",
  "geography(Point,4326)",
  "geography(PolygonZ,4269)",
  "geography(Point,4979)",
];
for (const type of cases) {
  const statement = "CREATE TEMP TABLE probe(p " + type + ")";
  let accepted = true,
    valid;
  try {
    sql(statement);
  } catch (error) {
    assert.match(
      error.stderr,
      /Invalid geometry type|out of range|Only lon\/lat/,
    );
    accepted = false;
  }
  try {
    valid = validateSchema(statement, target).valid;
  } catch (error) {
    if (!(error instanceof SqlSyntaxError)) throw error;
    valid = false;
  }
  assert.equal(valid, accepted, type);
}
console.log(
  image,
  sql("select postgis_version()"),
  cases.length,
  "types and both migration replays passed",
);

const { readFileSync } = await import("node:fs");
const { geographic } = await import("../dist/dialects/postgis-3.7.js");
const rows = sql(
  readFileSync(new URL("./postgis-srids.sql", import.meta.url), "utf8"),
).split("\n");
assert.equal(rows.length, geographic.size);
for (const row of rows) {
  const [id, t] = row.split("|");
  assert.equal(geographic.get(Number(id)), t === "t", row);
}
console.log(image, rows.length, "PostGIS geography SRID decisions matched");
