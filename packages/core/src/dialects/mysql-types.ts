import type { Stream } from "../parser/stream.js";
import { integer, parameters } from "../parser/data-type.js";
const groups = {
  integer:
    "TINYINT SMALLINT MEDIUMINT MIDDLEINT INT INTEGER BIGINT INT1 INT2 INT3 INT4 INT8",
  decimal: "DECIMAL DEC FIXED NUMERIC",
  float: "FLOAT DOUBLE REAL FLOAT4 FLOAT8",
  temporal: "TIME DATETIME TIMESTAMP",
  spatial:
    "GEOMETRY POINT LINESTRING POLYGON MULTIPOINT MULTILINESTRING MULTIPOLYGON GEOMETRYCOLLECTION GEOMCOLLECTION",
  char: "CHAR CHARACTER NCHAR VARCHAR VARCHARACTER NVARCHAR",
  text: "TINYTEXT TEXT MEDIUMTEXT LONGTEXT LONG",
  blob: "TINYBLOB BLOB MEDIUMBLOB LONGBLOB",
  binary: "BINARY VARBINARY",
  choices: "ENUM SET",
  other: "BIT YEAR DATE VECTOR SERIAL BOOL BOOLEAN JSON",
};
const families = new Map(
  Object.entries(groups).flatMap(([family, names]) =>
    names.split(" ").map((name) => [name, family] as const),
  ),
);
export function isMysqlType(word: string) {
  return families.has(word.toUpperCase());
}
export function mysqlSpatialType(type: string) {
  return families.get(type.toUpperCase()) === "spatial";
}
function bounds(
  base: string,
  family: string,
  variable: boolean,
  count: number,
): [number, number] {
  if (family === "temporal") return [0, 6];
  if (family === "decimal") return [0, 65];
  if (family === "float" && count === 1) return [0, 53];
  if (variable) return [0, 65535];
  switch (base) {
    case "YEAR":
      return [4, 4];
    case "BIT":
      return [1, 64];
    case "VECTOR":
      return [1, 16383];
    case "TEXT":
    case "BLOB":
      return [0, 4294967295];
    default:
      return [0, 255];
  }
}
export function mysqlCollation(s: Stream, modifiers: string[]) {
  const start = s.here();
  s.need("COLLATE");
  if (s.peek()?.kind === "string") s.take();
  else s.identifier();
  modifiers.push(s.source(start));
}
export function mysqlType(s: Stream, version: string) {
  const { here, is, eat, take, peek, fail, need, source, identifier } = s;
  const start = here(),
    national = eat("NATIONAL");
  const base = peek()?.text.toUpperCase() ?? "",
    family = families.get(base);
  if (version === "8.4" && base === "VECTOR")
    return fail("VECTOR is not available in MySQL 8.4");
  if (
    !family ||
    (national &&
      !["CHAR", "CHARACTER", "VARCHAR", "VARCHARACTER"].includes(base))
  )
    return fail("Expected MySQL data type");
  take();
  if (base === "DOUBLE") eat("PRECISION");
  if (base === "LONG" && !eat("VARBINARY")) eat("VARCHAR");
  const varying =
    ["CHAR", "CHARACTER", "NCHAR"].includes(base) && eat("VARYING");
  const name = source(start),
    modifiers: string[] = [];
  let args: string[] = [];
  if (family === "choices") {
    need("(");
    args = s.list(() => {
      if (peek()?.kind !== "string") fail("Expected string member");
      return take().text;
    });
    need(")");
  } else args = parameters(s);
  const variable =
    varying ||
    ["VARCHAR", "VARCHARACTER", "NVARCHAR", "VARBINARY"].includes(base);
  if (family === "choices") {
    if (args.length > (base === "SET" ? 64 : 65535)) fail("Too many members");
  } else {
    const limit =
      family === "decimal" || family === "float"
        ? 2
        : ["integer", "temporal", "char", "binary"].includes(family) ||
            ["BIT", "YEAR", "TEXT", "BLOB", "VECTOR"].includes(base)
          ? 1
          : 0;
    if (args.length === 1 && ["REAL", "DOUBLE", "FLOAT8"].includes(base))
      fail("Expected scale");
    if (args.length > limit || (variable && !args.length))
      fail("Invalid type argument count for " + name);
    if (args.length) {
      const [min, max] = bounds(base, family, variable, args.length);
      const precision = integer(s, args[0], min, max);
      if (args[1]) integer(s, args[1], 0, Math.min(30, precision));
    }
  }
  while (true) {
    const mark = here();
    if (is("COLLATE")) {
      mysqlCollation(s, modifiers);
      continue;
    }
    if (
      ["integer", "decimal", "float"].includes(family) &&
      ["SIGNED", "UNSIGNED", "ZEROFILL"].some(is)
    )
      take();
    else if (family === "spatial" && eat("SRID")) {
      integer(s, peek()?.text ?? "", 0, 4294967295);
      take();
    } else if (["char", "text", "choices"].includes(family)) {
      if (["ASCII", "UNICODE", "BINARY", "BYTE"].some(is)) take();
      else if (is("CHARACTER") || is("CHARSET")) {
        if (eat("CHARACTER")) need("SET");
        else take();
        if (peek()?.kind === "string") take();
        else identifier();
      } else break;
    } else break;
    modifiers.push(source(mark));
  }
  return {
    name,
    builtIn: true,
    arguments: args,
    modifiers,
    dimensions: [] as string[],
  };
}
