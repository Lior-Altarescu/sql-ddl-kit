import { pgSettings, type PostgresPlugin } from "./settings.js";
import type { Stream } from "../parser/stream.js";
import { integer, parameters } from "../parser/data-type.js";
const intervals: Record<string, string[]> = {
  YEAR: ["MONTH"],
  MONTH: [],
  DAY: ["HOUR", "MINUTE", "SECOND"],
  HOUR: ["MINUTE", "SECOND"],
  MINUTE: ["SECOND"],
  SECOND: [],
};
const simple = new Set(
  "SMALLINT INT INTEGER BIGINT INT2 INT4 INT8 REAL FLOAT4 FLOAT8 SMALLSERIAL SERIAL BIGSERIAL SERIAL2 SERIAL4 SERIAL8 MONEY BOOLEAN BOOL BYTEA DATE JSON JSONB JSONPATH XML UUID POINT LINE LSEG BOX PATH POLYGON CIRCLE INET CIDR MACADDR MACADDR8 TEXT TSVECTOR TSQUERY OID ACLITEM CID GTSVECTOR INT2VECTOR NAME OIDVECTOR PG_BRIN_BLOOM_SUMMARY PG_BRIN_MINMAX_MULTI_SUMMARY PG_DEPENDENCIES PG_LSN PG_MCV_LIST PG_NDISTINCT PG_NODE_TREE PG_SNAPSHOT REFCURSOR REGCLASS REGCOLLATION REGCONFIG REGDICTIONARY REGNAMESPACE REGOPER REGOPERATOR REGPROC REGPROCEDURE REGROLE REGTYPE TID TXID_SNAPSHOT XID XID8 INT4RANGE INT8RANGE NUMRANGE TSRANGE TSTZRANGE DATERANGE INT4MULTIRANGE INT8MULTIRANGE NUMMULTIRANGE TSMULTIRANGE TSTZMULTIRANGE DATEMULTIRANGE".split(
    " ",
  ),
);
const parameterized = new Set(
  "NUMERIC DECIMAL DEC VARCHAR BPCHAR CHAR CHARACTER NATIONAL NCHAR BIT VARBIT FLOAT TIME TIMESTAMP TIMETZ TIMESTAMPTZ INTERVAL".split(
    " ",
  ),
);
export function postgresType(
  s: Stream,
  version: string,
  extensions: ReadonlyMap<string, string | undefined>,
  plugins: readonly PostgresPlugin[] = [],
  allowCollation = true,
  discovered = false,
  extra: readonly import("./settings.js").ExtensionType[] = [],
) {
  const { here, is, eat, peek, take, fail, need, source, qualified } = s;
  const start = here(),
    plain = peek()?.kind === "word" && peek(1)?.text !== ".";
  const base = plain ? peek()!.text.toUpperCase() : "";
  const parts = qualified();
  const catalogName =
    parts.length === 1 || (parts.length === 2 && parts[0] === "pg_catalog")
      ? parts.at(-1)!
      : "";
  const canonical =
    catalogName === catalogName.toLowerCase() ? catalogName.toUpperCase() : "";
  const simpleType =
    simple.has(canonical) ||
    (version === "19" && ["OID8", "REGDATABASE"].includes(canonical));
  const builtIn =
    simpleType || parameterized.has(canonical) || base === "DOUBLE";

  if (base === "DOUBLE") need("PRECISION");
  if (base === "NATIONAL" && !eat("CHAR")) need("CHARACTER");
  if (["NATIONAL", "CHAR", "CHARACTER", "NCHAR", "BIT"].includes(base))
    eat("VARYING");
  const name = source(start),
    args = parameters(s),
    modifiers: string[] = [],
    dimensions: string[] = [];
  const time = ["TIME", "TIMESTAMP"].includes(base);
  if (time && (is("WITH") || is("WITHOUT"))) {
    const mark = here();
    take();
    need("TIME");
    need("ZONE");
    modifiers.push(source(mark));
  }
  if (
    base === "INTERVAL" &&
    Object.hasOwn(intervals, peek()?.text.toUpperCase() ?? "")
  ) {
    if (args.length) fail("Interval precision must follow SECOND");
    const mark = here(),
      field = take().text.toUpperCase();
    let last = field;
    if (eat("TO")) {
      last = peek()?.text.toUpperCase() ?? "";
      if (!intervals[field].includes(last)) fail("Invalid interval range");
      take();
    }
    modifiers.push(source(mark));
    if (last === "SECOND" && !args.length) args.push(...parameters(s));
  }
  if (args.length) {
    if (["NUMERIC", "DECIMAL", "DEC"].includes(base)) {
      if (args.length > 2) fail("Expected precision and optional scale");
      integer(s, args[0], 1, 1000);
      if (args[1]) integer(s, args[1], -1000, 1000);
    } else if (simpleType || base === "DOUBLE")
      fail("Unexpected type arguments for " + name);
    else if (parameterized.has(base)) {
      if (args.length !== 1) fail("Expected one type argument");
      const temporal =
        time || ["INTERVAL", "TIMETZ", "TIMESTAMPTZ"].includes(base);
      integer(
        s,
        args[0],
        temporal ? 0 : 1,
        base === "FLOAT"
          ? 53
          : temporal
            ? 2147483647
            : ["BIT", "VARBIT"].includes(base)
              ? 83886080
              : 10485760,
      );
    }
  }
  const array = eat("ARRAY");
  if (array && !is("[")) dimensions.push("");
  while (eat("[")) {
    const size = peek()?.kind === "number" ? take().text : "";
    if (array && !size) fail("Expected ARRAY bound");
    if (size) integer(s, size, 0, 2147483647);
    dimensions.push(size);
    need("]");
    if (array) break;
  }
  if (allowCollation && eat("COLLATE")) {
    const mark = here();
    qualified();
    modifiers.push("COLLATE " + source(mark));
  }
  const local = parts.at(-1)!;
  const types = pgSettings(version, plugins, discovered, extra).types;
  const spec = types.get(parts.join(".")) ?? types.get(local);
  if (!builtIn && spec && (!spec.extension || extensions.has(spec.extension))) {
    const schema =
      spec.schema ??
      extensions.get(spec.extension) ??
      plugins.find((p) => p.extension === spec.extension)?.schema ??
      "public";
    if (
      (parts.length === 1 && spec.visible !== false) ||
      (parts.length === 2 && parts[0] === schema)
    ) {
      const bounds = spec.modifiers ?? [];
      // PostGIS 3.7 reads the first two modifiers and ignores trailing literals.
      const spatial =
        spec.extension === "postgis" &&
        ["geometry", "geography"].includes(local);
      if (
        (!spatial &&
          args.length > bounds.length &&
          (!spec.hasModifiers || !!spec.modifiers)) ||
        bounds.slice(args.length).some((b) => !b.optional)
      )
        fail("Invalid modifier count for " + local);
      args.forEach((arg, i) => {
        const rule = bounds[i];
        if (!rule) return;
        if ("values" in rule) {
          if (
            !rule.values.some(
              (v) =>
                v.toLowerCase() ===
                (spatial
                  ? arg.replace(/^(['"])(.*)\1$/, "$2")
                  : arg
                ).toLowerCase(),
            )
          )
            fail("Unsupported modifier " + arg + " for " + local);
        } else integer(s, arg, rule.min, rule.max);
      });
      return {
        name,
        builtIn: false,
        extension: spec.extension || undefined,
        collatable: spec.collatable ?? false,
        arguments: args,
        modifiers,
        dimensions,
      };
    }
  }
  return { name, builtIn, arguments: args, modifiers, dimensions };
}
