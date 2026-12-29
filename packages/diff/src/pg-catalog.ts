import type { Target } from "sql-ddl-kit";
import {
  captureSchema,
  validName,
  type CatalogQuery,
  type SchemaSnapshot,
} from "./introspect.js";

export type PgTarget = Extract<Target, { dialect: "postgresql" }>;
const kinds = [
  "schema",
  "relation",
  "column",
  "trigger",
  "function",
  "procedure",
  "policy",
  "sequence",
  "enum",
  "domain",
  "composite",
  "range",
  "extension",
  "defaultPrivileges",
  "index",
] as const;
export interface PostgresCatalogObject {
  kind: (typeof kinds)[number];
  path: string[];
  /** Server-generated JSONB text. Preserve exact values and never execute it. */
  definition: string;
}
export interface PostgresCatalog {
  snapshot: SchemaSnapshot;
  objects: PostgresCatalogObject[];
}

// Grant order is incidental. Keep a missing ACL distinct from an explicit
// empty ACL, which may revoke default privileges such as PUBLIC EXECUTE.
// Only pass fixed catalog column references here.
function acl(column: string) {
  return `CASE WHEN ${column} IS NOT NULL THEN ARRAY(
  SELECT privilege::text FROM pg_catalog.unnest(${column}) AS privilege
  ORDER BY privilege::text COLLATE "C") END`;
}

// One statement gives both inventories the same MVCC snapshot. Never include
// last_value, serial counters, row data or server-local OIDs in identities.
function inventory(relations: string, hex: string) {
  return `WITH ns AS (SELECT * FROM pg_catalog.pg_namespace
 WHERE nspname=pg_catalog.convert_from(pg_catalog.decode('${hex}','hex'),'UTF8')),
 rel AS (SELECT c.* FROM pg_catalog.pg_class c JOIN ns ON ns.oid=c.relnamespace
 WHERE c.relkind IN ('r','p','v','S')),
 objects(kind,path,details) AS (
 SELECT 'schema',ARRAY[nspname::text],pg_catalog.jsonb_build_object('owner',pg_catalog.pg_get_userbyid(nspowner),'acl',${acl("nspacl")}) FROM ns
 UNION ALL
 SELECT 'relation',ARRAY[c.relname::text],pg_catalog.jsonb_build_object('owner',pg_catalog.pg_get_userbyid(c.relowner),
 'acl',${acl("c.relacl")},'rls',c.relrowsecurity,'force',c.relforcerowsecurity) FROM rel c WHERE c.relkind<>'S'
 UNION ALL
 SELECT 'column',ARRAY[c.relname::text,a.attname::text],pg_catalog.jsonb_build_object('acl',${acl("a.attacl")})
 FROM rel c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid WHERE a.attacl IS NOT NULL AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL
 SELECT 'index',ARRAY[c.relname::text,i.relname::text],pg_catalog.jsonb_build_object('definition',pg_catalog.pg_get_indexdef(i.oid),
 'options',i.reloptions,'tablespace',t.spcname) FROM rel c JOIN pg_catalog.pg_index x ON x.indrelid=c.oid
 JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid LEFT JOIN pg_catalog.pg_tablespace t ON t.oid=i.reltablespace
 UNION ALL
 SELECT 'trigger',ARRAY[c.relname::text,t.tgname::text],pg_catalog.jsonb_build_object('enabled',t.tgenabled,
 'definition',pg_catalog.pg_get_triggerdef(t.oid,false)) FROM rel c JOIN pg_catalog.pg_trigger t ON t.tgrelid=c.oid WHERE NOT t.tgisinternal
 UNION ALL
 SELECT CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END,
 ARRAY[p.proname::text, '('||pg_catalog.oidvectortypes(p.proargtypes)||')'],
 pg_catalog.jsonb_build_object('definition',pg_catalog.pg_get_functiondef(p.oid),'owner',pg_catalog.pg_get_userbyid(p.proowner),
 'acl',${acl("p.proacl")},'securityDefiner',p.prosecdef,'settings',p.proconfig)
 FROM pg_catalog.pg_proc p JOIN ns ON ns.oid=p.pronamespace WHERE p.prokind IN ('f','p','w')
 UNION ALL
 SELECT 'policy',ARRAY[c.relname::text,p.polname::text],pg_catalog.jsonb_build_object('command',p.polcmd,'permissive',p.polpermissive,
 'roles',ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(r)) END FROM pg_catalog.unnest(p.polroles) r ORDER BY 1),
 'using',pg_catalog.pg_get_expr(p.polqual,c.oid),'check',pg_catalog.pg_get_expr(p.polwithcheck,c.oid))
 FROM rel c JOIN pg_catalog.pg_policy p ON p.polrelid=c.oid
 UNION ALL
 SELECT 'sequence',ARRAY[c.relname::text],pg_catalog.jsonb_build_object('owner',pg_catalog.pg_get_userbyid(c.relowner),'acl',${acl("c.relacl")},
 'type',pg_catalog.format_type(s.seqtypid,NULL),'start',s.seqstart::text,'min',s.seqmin::text,'max',s.seqmax::text,
 'increment',s.seqincrement::text,'cache',s.seqcache::text,'cycle',s.seqcycle,'persistence',c.relpersistence,
 'ownedBy', (SELECT pg_catalog.jsonb_build_array(n.nspname,b.relname,a.attname,d.deptype)
 FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_class b ON b.oid=d.refobjid
 JOIN pg_catalog.pg_namespace n ON n.oid=b.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=b.oid AND a.attnum=d.refobjsubid
 WHERE d.classid='pg_catalog.pg_class'::regclass AND d.objid=c.oid AND d.refclassid=d.classid AND d.deptype IN ('i','a')))
 FROM rel c JOIN pg_catalog.pg_sequence s ON s.seqrelid=c.oid
 UNION ALL
 SELECT CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'c' THEN 'composite' ELSE 'range' END,
 ARRAY[t.typname::text],pg_catalog.jsonb_build_object('owner',pg_catalog.pg_get_userbyid(t.typowner),'acl',${acl("t.typacl")},
 'labels',ARRAY(SELECT enumlabel FROM pg_catalog.pg_enum WHERE enumtypid=t.oid ORDER BY enumsortorder),
 'base',pg_catalog.format_type(NULLIF(t.typbasetype,0),t.typtypmod),'notNull',t.typnotnull,'default',pg_catalog.pg_get_expr(t.typdefaultbin,0),
 'collation',NULLIF(t.typcollation,0)::regcollation::text,
 'checks',ARRAY(SELECT pg_catalog.jsonb_build_array(conname,pg_catalog.pg_get_constraintdef(oid),convalidated) FROM pg_catalog.pg_constraint WHERE contypid=t.oid ORDER BY conname),
 'attributes',ARRAY(SELECT pg_catalog.jsonb_build_array(attname,pg_catalog.format_type(atttypid,atttypmod),NULLIF(attcollation,0)::regcollation::text)
 FROM pg_catalog.pg_attribute WHERE attrelid=t.typrelid AND attnum>0 AND NOT attisdropped ORDER BY attnum),
 'range',(SELECT pg_catalog.jsonb_build_array(pg_catalog.format_type(r.rngsubtype,NULL),pg_catalog.format_type(r.rngmultitypid,NULL),r.rngcanonical::text,r.rngsubdiff::text,op.opcname,n.nspname,NULLIF(r.rngcollation,0)::regcollation::text)
 FROM pg_catalog.pg_range r JOIN pg_catalog.pg_opclass op ON op.oid=r.rngsubopc JOIN pg_catalog.pg_namespace n ON n.oid=op.opcnamespace WHERE r.rngtypid=t.oid))
 FROM pg_catalog.pg_type t JOIN ns ON ns.oid=t.typnamespace LEFT JOIN pg_catalog.pg_class c ON c.oid=t.typrelid
 WHERE t.typtype IN ('d','e','r') OR c.relkind='c'
 UNION ALL
 SELECT 'extension',ARRAY[e.extname::text],pg_catalog.jsonb_build_object('version',e.extversion,'owner',pg_catalog.pg_get_userbyid(e.extowner),'relocatable',e.extrelocatable)
 FROM pg_catalog.pg_extension e JOIN ns ON ns.oid=e.extnamespace
 UNION ALL
 SELECT 'defaultPrivileges',ARRAY[pg_catalog.pg_get_userbyid(d.defaclrole)::text,d.defaclobjtype::text],pg_catalog.jsonb_build_object('acl',${acl("d.defaclacl")})
 FROM pg_catalog.pg_default_acl d JOIN ns ON ns.oid=d.defaclnamespace
 )
 SELECT r.version,r.name,r.kind::text,r.ddl,NULL::text AS object_path,NULL::text AS definition FROM (${relations}) r
 UNION ALL SELECT NULL,NULL,kind,NULL,pg_catalog.array_to_json(path)::text,details::text FROM objects`;
}

function index(objects: PostgresCatalogObject[], schema: string) {
  const map = new Map<string, PostgresCatalogObject>();
  for (const object of objects) {
    const { kind, path, definition } = object;
    if (!kinds.includes(kind) || !Array.isArray(path) || !path.length)
      throw new Error("Malformed PostgreSQL catalog object");
    for (const name of path) validName(name);
    validName(definition);
    const key = JSON.stringify([kind, ...path]);
    if (map.has(key)) throw new Error("Duplicate PostgreSQL catalog object");
    map.set(key, object);
  }
  if (!map.has(JSON.stringify(["schema", schema])))
    throw new Error("Missing PostgreSQL schema metadata");
  return map;
}

export async function introspectPostgresCatalog(
  query: CatalogQuery,
  target: PgTarget,
  schema: string,
): Promise<PostgresCatalog> {
  if (target.dialect !== "postgresql")
    throw new Error("Expected PostgreSQL target");
  const objects: PostgresCatalogObject[] = [];
  const snapshot = await captureSchema(
    query,
    target,
    schema,
    new Set(),
    async (sql, hex) => {
      const rows = await query(inventory(sql, hex));
      return rows.filter((row) => {
        if (row.object_path === null) return true;
        objects.push({
          kind: row.kind as PostgresCatalogObject["kind"],
          path: JSON.parse(String(row.object_path)),
          definition: row.definition as string,
        });
        return false;
      });
    },
  );
  index(objects, schema);
  return { snapshot, objects };
}

export function postgresChanges(
  current: PostgresCatalog,
  desired: PostgresCatalog,
) {
  const schema = current.snapshot.schema;
  if (schema !== desired.snapshot.schema)
    throw new Error("PostgreSQL catalog schemas must match");
  const a = index(current.objects, schema),
    b = index(desired.objects, schema);
  return [...new Set([...a.keys(), ...b.keys()])].sort().flatMap((key) => {
    const before = a.get(key),
      after = b.get(key);
    return before?.definition === after?.definition
      ? []
      : [
          {
            kind: !before
              ? ("add" as const)
              : !after
                ? ("drop" as const)
                : ("alter" as const),
            before,
            after,
          },
        ];
  });
}
