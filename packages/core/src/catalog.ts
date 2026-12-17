import { resolveDialect, type PostgresTarget } from "./dialects/index.js";
import { pgSettings, type PostgresPlugin } from "./dialects/settings.js";

export interface PostgresManifest {
  format: "postgres-catalog/v1";
  serverVersionNum: number;
  encoding: string;
  standardConformingStrings: boolean;
  databaseCollation: string;
  searchPath: string[];
  collations: {
    schema: string;
    name: string;
    encoding: string;
    deterministic: boolean;
    visible: boolean;
  }[];
  types?: import("./dialects/settings.js").ExtensionType[];
  extensions: (PostgresPlugin & { version: string })[];
}

// One statement gives all rows the same MVCC snapshot. Never read application rows or function bodies.
export const postgresCatalogSQL: string = `
WITH members AS MATERIALIZED (
 SELECT d.classid,d.objid,d.refobjid AS ext
 FROM pg_catalog.pg_depend d WHERE d.deptype='e' AND d.refclassid='pg_catalog.pg_extension'::regclass
), names AS MATERIALIZED (
 SELECT t.oid,pg_catalog.format_type(t.oid,NULL) AS name FROM pg_catalog.pg_type t
), definitions AS MATERIALIZED (
 SELECT m.ext,jsonb_build_object('name',t.typname,'schema',n.nspname,'kind',t.typtype,
 'collatable',t.typcollation<>0,'hasModifiers',t.typmodin<>0,'visible',pg_catalog.pg_type_is_visible(t.oid))
 || CASE WHEN t.typmodin<>0 THEN jsonb_build_object('modifierInput',t.typmodin::regproc::text) ELSE '{}'::jsonb END
 || CASE WHEN t.typtype='e' THEN jsonb_build_object('labels',ARRAY(SELECT enumlabel FROM pg_catalog.pg_enum WHERE enumtypid=t.oid ORDER BY enumsortorder)) ELSE '{}'::jsonb END
 || CASE WHEN t.typtype='d' THEN jsonb_build_object('domain',jsonb_build_object(
 'base',pg_catalog.format_type(t.typbasetype,NULL),'declaration',pg_catalog.format_type(t.typbasetype,t.typtypmod),
 'notNull',t.typnotnull,'default',t.typdefault,'checks',coalesce((SELECT jsonb_agg(jsonb_build_object(
 'name',c.conname,'expression',pg_catalog.pg_get_expr(c.conbin,0),'validated',c.convalidated) ORDER BY c.conname)
 FROM pg_catalog.pg_constraint c WHERE c.contypid=t.oid AND c.contype='c'),'[]'::jsonb))) ELSE '{}'::jsonb END AS item
 FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
 LEFT JOIN members m ON m.classid='pg_catalog.pg_type'::regclass AND m.objid=t.oid
 WHERE m.ext IS NOT NULL OR (n.nspname NOT IN ('pg_catalog','information_schema') AND t.typtype IN ('d','b','e','r','m') AND t.typelem=0)
), objects AS (
 SELECT ext,'types' AS kind,item FROM definitions WHERE ext IS NOT NULL
 UNION ALL
 SELECT m.ext,'functions',jsonb_strip_nulls(jsonb_build_object('name',p.proname,'schema',n.nspname,
 'visible',pg_catalog.pg_function_is_visible(p.oid),
 'kind',CASE p.prokind WHEN 'a' THEN 'aggregate' WHEN 'w' THEN 'window' WHEN 'p' THEN 'procedure' ELSE 'scalar' END,
 'generated',CASE WHEN p.prokind='f' AND NOT p.proretset AND p.provolatile='i' THEN 'allowed' ELSE 'disallowed' END,
 'volatility',CASE p.provolatile WHEN 'i' THEN 'immutable' WHEN 's' THEN 'stable' ELSE 'volatile' END,
 'returnsSet',p.proretset,'returns',r.name,'variadic',v.name,
 'minArgs',greatest(0,p.pronargs-p.pronargdefaults-(p.provariadic<>0)::int),
 'maxArgs',CASE WHEN p.provariadic=0 THEN p.pronargs END,
 'parameters',ARRAY(SELECT x.name FROM unnest(p.proargtypes) WITH ORDINALITY a(id,i) JOIN names x ON x.oid=a.id ORDER BY a.i)))
 || CASE WHEN p.provariadic<>0 THEN '{"maxArgs":null}'::jsonb ELSE '{}'::jsonb END
 FROM members m JOIN pg_catalog.pg_proc p ON m.classid='pg_catalog.pg_proc'::regclass AND m.objid=p.oid
 JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace JOIN names r ON r.oid=p.prorettype LEFT JOIN names v ON v.oid=p.provariadic
 UNION ALL
 SELECT m.ext,'operators',jsonb_build_object('operator',o.oprname,'schema',n.nspname,'visible',pg_catalog.pg_operator_is_visible(o.oid),
 'left',coalesce(l.name,'-'),'right',coalesce(r.name,'-'),'result',t.name,'immutable',p.provolatile='i')
 FROM members m JOIN pg_catalog.pg_operator o ON m.classid='pg_catalog.pg_operator'::regclass AND m.objid=o.oid
 JOIN pg_catalog.pg_namespace n ON n.oid=o.oprnamespace JOIN pg_catalog.pg_proc p ON p.oid=o.oprcode
 LEFT JOIN names l ON l.oid=o.oprleft LEFT JOIN names r ON r.oid=o.oprright JOIN names t ON t.oid=o.oprresult
 UNION ALL
 SELECT m.ext,'casts',jsonb_build_object('from',s.name,'to',t.name,'context',
 CASE c.castcontext WHEN 'i' THEN 'implicit' WHEN 'a' THEN 'assignment' ELSE 'explicit' END,'immutable',coalesce(p.provolatile='i',c.castmethod='b'))
 FROM members m JOIN pg_catalog.pg_cast c ON m.classid='pg_catalog.pg_cast'::regclass AND m.objid=c.oid
 JOIN names s ON s.oid=c.castsource JOIN names t ON t.oid=c.casttarget LEFT JOIN pg_catalog.pg_proc p ON p.oid=c.castfunc
), grouped AS (
 SELECT ext,kind,jsonb_agg(item ORDER BY item) AS items FROM objects GROUP BY ext,kind
)
SELECT jsonb_build_object('format','postgres-catalog/v1','serverVersionNum',current_setting('server_version_num')::int,
 'encoding',current_setting('server_encoding'),'standardConformingStrings',current_setting('standard_conforming_strings')::boolean,
 'databaseCollation',(SELECT datcollate FROM pg_catalog.pg_database WHERE datname=current_database()),
 'searchPath',current_schemas(true), 'types',coalesce((SELECT jsonb_agg(item ORDER BY item) FROM definitions WHERE ext IS NULL),'[]'::jsonb),
 'collations',(SELECT jsonb_agg(jsonb_build_object('schema',n.nspname,'name',c.collname,'encoding',pg_encoding_to_char(c.collencoding),
 'deterministic',c.collisdeterministic,'visible',pg_collation_is_visible(c.oid)) ORDER BY n.nspname,c.collname,c.collencoding)
 FROM pg_catalog.pg_collation c JOIN pg_catalog.pg_namespace n ON n.oid=c.collnamespace
 WHERE c.collencoding IN (-1,pg_char_to_encoding(current_setting('server_encoding')))),
 'extensions',coalesce((SELECT jsonb_agg(jsonb_build_object('extension',e.extname,'schema',n.nspname,'version',e.extversion,
 'types','[]'::jsonb,'functions','[]'::jsonb,'operators','[]'::jsonb,'casts','[]'::jsonb) ||
 coalesce((SELECT jsonb_object_agg(kind,items) FROM grouped WHERE ext=e.oid),'{}'::jsonb) ORDER BY e.extname)
 FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace),'[]'::jsonb)) AS manifest`;

export interface PostgresCatalogClient {
  query(sql: string): Promise<{ rows: { manifest: unknown }[] }>;
}

export async function discoverPostgresCatalog(
  client: PostgresCatalogClient,
): Promise<PostgresManifest> {
  const { rows } = await client.query(postgresCatalogSQL);
  const data = rows[0]?.manifest;
  const manifest = typeof data === "string" ? JSON.parse(data) : data;
  check(manifest);
  return manifest;
}

function check(data: unknown): asserts data is PostgresManifest {
  const m = data as PostgresManifest;
  const strings = (a: unknown) =>
    Array.isArray(a) && a.every((s) => typeof s === "string");
  if (
    m?.format !== "postgres-catalog/v1" ||
    !Number.isInteger(m.serverVersionNum) ||
    typeof m.encoding !== "string" ||
    typeof m.standardConformingStrings !== "boolean" ||
    typeof m.databaseCollation !== "string" ||
    !strings(m.searchPath) ||
    !Array.isArray(m.collations) ||
    !Array.isArray(m.extensions)
  )
    throw new TypeError("Invalid PostgreSQL catalog manifest");
  for (const c of m.collations)
    if (
      !c ||
      !strings([c.name, c.schema, c.encoding]) ||
      typeof c.visible !== "boolean" ||
      typeof c.deterministic !== "boolean"
    )
      throw new TypeError("Invalid catalog collation");
  if (m.types !== undefined && !Array.isArray(m.types))
    throw new TypeError("Invalid catalog types");
  for (const t of [
    ...(m.types ?? []),
    ...m.extensions.flatMap((p) => p?.types ?? []),
  ]) {
    if (!t || typeof t.name !== "string" || typeof t.collatable !== "boolean")
      throw new TypeError("Invalid catalog type");
    if (t.labels !== undefined && !strings(t.labels))
      throw new TypeError("Invalid enum labels");
    const d = t.domain;
    if (
      d &&
      (!strings([d.base, d.declaration]) ||
        typeof d.notNull !== "boolean" ||
        !Array.isArray(d.checks) ||
        !d.checks.every(
          (c) =>
            c &&
            strings([c.name, c.expression]) &&
            typeof c.validated === "boolean",
        ))
    )
      throw new TypeError("Invalid domain definition");
    if (
      t.modifiers &&
      (!Array.isArray(t.modifiers) ||
        !t.modifiers.every(
          (r) =>
            r &&
            ("values" in r
              ? strings(r.values)
              : Number.isInteger(r.min) &&
                Number.isInteger(r.max) &&
                r.min <= r.max),
        ))
    )
      throw new TypeError("Invalid modifier rules");
  }
  const seen = new Set<string>();
  for (const p of m.extensions) {
    if (
      !p ||
      !strings([p.extension, p.schema, p.version]) ||
      seen.has(p.extension) ||
      !Array.isArray(p.types) ||
      !Array.isArray(p.functions) ||
      !Array.isArray(p.operators) ||
      !Array.isArray(p.casts)
    )
      throw new TypeError("Invalid or duplicate catalog extension");
    seen.add(p.extension);

    for (const f of p.functions)
      if (
        !f ||
        !strings([f.name, f.returns]) ||
        !strings(f.parameters) ||
        !Number.isInteger(f.minArgs) ||
        !(f.maxArgs === null || Number.isInteger(f.maxArgs)) ||
        !["scalar", "aggregate", "window", "procedure"].includes(f.kind) ||
        !["immutable", "stable", "volatile"].includes(f.volatility!)
      )
        throw new TypeError("Invalid catalog function");
    for (const o of p.operators)
      if (
        !o ||
        !strings([o.operator, o.left, o.right, o.result]) ||
        typeof o.immutable !== "boolean"
      )
        throw new TypeError("Invalid catalog operator");
    for (const c of p.casts)
      if (
        !c ||
        !strings([c.from, c.to]) ||
        !["implicit", "assignment", "explicit"].includes(c.context) ||
        typeof c.immutable !== "boolean"
      )
        throw new TypeError("Invalid catalog cast");
  }
  if (![18, 19].includes(Math.floor(m.serverVersionNum / 10000)))
    throw new RangeError("Unsupported PostgreSQL catalog version");
}

export function postgresTarget(data: unknown): PostgresTarget {
  check(data);
  const version = String(Math.floor(data.serverVersionNum / 10000)) as
    "18" | "19";
  const base = pgSettings(version);
  const plugins = structuredClone(data.extensions);
  const catalogTypes = structuredClone(data.types ?? []);
  for (const p of plugins)
    for (const t of p.types) {
      if (
        p.extension === "postgis" &&
        ["geometry", "geography"].includes(t.name) &&
        !t.modifiers
      ) {
        const shapes =
          "Geometry Point LineString Polygon MultiPoint MultiLineString MultiPolygon GeometryCollection CircularString CompoundCurve CurvePolygon MultiCurve MultiSurface PolyhedralSurface Triangle TIN".split(
            " ",
          );
        t.modifiers = [
          {
            values: shapes.flatMap((shape) =>
              ["", "Z", "M", "ZM"].map((suffix) => shape + suffix),
            ),
            optional: true,
          },
          { min: -2147483648, max: 2147483647, optional: true },
        ];
      }
      const known = base.types.get(t.name);
      if (!t.modifiers && known?.extension === p.extension && known.modifiers)
        t.modifiers = structuredClone(known.modifiers);
    }
  for (const t of [...catalogTypes, ...plugins.flatMap((p) => p.types)]) {
    if (t.modifiers) continue;
    const input = t.modifierInput;
    if (input === "varchartypmodin" || input === "bpchartypmodin")
      t.modifiers = [{ min: 1, max: 10485760, optional: true }];
    if (input === "numerictypmodin")
      t.modifiers = [
        { min: 1, max: 1000, optional: true },
        { min: -1000, max: 1000, optional: true },
      ];
    if (input === "bittypmodin" || input === "varbittypmodin")
      t.modifiers = [{ min: 1, max: 83886080, optional: true }];
  }
  const target = {
    dialect: "postgresql" as const,
    version,
    encoding: data.encoding,
    standardConformingStrings: data.standardConformingStrings,
    plugins,
    catalogTypes,
    extensions: plugins.map((p) => p.extension),
    catalogCollations: structuredClone(data.collations),
  };
  resolveDialect(target);
  return target;
}
