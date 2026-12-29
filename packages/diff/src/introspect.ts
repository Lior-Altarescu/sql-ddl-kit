import {
  buildSchema,
  generate,
  parse,
  tokenize,
  type Schema,
  type Target,
  type CreateTable,
  type CreateView,
  type CreateIndex,
} from "sql-ddl-kit";

/** Supply a dedicated read-only connection. Return the driver's rows, not fields. */
export type CatalogQuery = (
  sql: string,
) => Promise<readonly Record<string, unknown>[]>;

export interface SchemaSnapshot {
  format: "sql-ddl-kit-diff/v1";
  dialect: Target["dialect"];
  version: string;
  schema: string;
  sql: string;
}

export function validName(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(value)
  )
    throw new Error("Expected a non-empty schema or relation name");
}

// A child partition inherits its parent's columns. Resolve dependencies before
// replay, since a catalog is usually sorted by name, not by creation order.
function project(
  sql: string,
  target: Target,
  schema: string,
  references?: Schema,
) {
  const local = (path: string[]) => {
    if (path.length === 2 && path[0] === schema) path.shift();
    if (path.length !== 1)
      throw new Error("Cross-schema reference in snapshot");
  };
  const nodes = new Map<string, CreateTable | CreateView>();
  const indexes: CreateIndex[] = [];
  for (const stmt of parse(sql, target)) {
    if (stmt.kind === "CreateTable" && !stmt.temporary) {
      if (stmt.partitionOf) local(stmt.partitionOf.parent);
      delete stmt.options.AUTO_INCREMENT;
      for (const c of [
        ...stmt.constraints,
        ...stmt.columns.flatMap((col) => col.constraints),
      ])
        if (c.kind === "ForeignKey") local(c.table);
    } else if (stmt.kind === "CreateIndex") local(stmt.table);
    else if (stmt.kind === "CreateView" && !stmt.replace) {
      local(stmt.from);
      // Restrict the projection to one local source. A reference to another
      // table or namespace must never be rewritten into a different column.
      const projectColumn = (parts: string[]) => {
        if (parts.length === 3 && parts[0] === schema) parts.shift();
        if (parts.length === 2 && parts[0] === stmt.from[0]) parts.shift();
        if (parts.length !== 1) throw new Error("Unsupported view reference");
      };
      stmt.columns.forEach(projectColumn);
      JSON.stringify(stmt.where, (_, node) => {
        if (node?.kind === "Reference") projectColumn(node.name);
        return node;
      });
    } else
      throw new Error(
        "Snapshot requires permanent tables, indexes or simple views",
      );
    local(stmt.name);
    if ("ifNotExists" in stmt && stmt.ifNotExists)
      throw new Error("Conditional object in snapshot");
    if (stmt.kind === "CreateIndex") indexes.push(stmt);
    else {
      if (nodes.has(stmt.name[0]))
        throw new Error("Duplicate relation in snapshot");
      nodes.set(stmt.name[0], stmt);
    }
  }
  const sorted: (CreateTable | CreateView | CreateIndex)[] = [];
  const done = new Set<string>();
  for (const name of nodes.keys()) {
    const path = new Set<string>();
    let current: string | undefined = name;
    while (current !== undefined && !done.has(current)) {
      if (path.has(current)) throw new Error("Cyclic dependency in snapshot");
      path.add(current);
      const node: CreateView | CreateTable | undefined = nodes.get(current);
      if (!node) throw new Error("Missing permanent source in snapshot");
      if (node.kind === "CreateView") current = node.from[0];
      else {
        current = node.partitionOf?.parent[0];
        if (current !== undefined) {
          const p = nodes.get(current);
          if (p?.kind !== "CreateTable" || !p.partitionBy)
            throw new Error("Missing permanent partitioned parent in snapshot");
        }
      }
    }
    for (const id of [...path].reverse()) {
      done.add(id);
      sorted.push(nodes.get(id)!);
    }
  }
  const result = generate([...sorted, ...indexes], target);
  const model = buildSchema(result, target);
  for (const fk of model.relationships)
    if (!model.getTable(fk.table) && !references?.getTable(fk.table))
      throw new Error("Missing foreign key target in snapshot");
  return result;
}
export function readSnapshot(value: unknown, target: Target): string {
  return snapshotDDL(value, target);
}
export function snapshotDDL(
  value: unknown,
  target: Target,
  references?: Schema,
): string {
  const s = value as Partial<SchemaSnapshot> | null;
  if (
    s?.format !== "sql-ddl-kit-diff/v1" ||
    !target.version ||
    s.version !== target.version ||
    s.dialect !== target.dialect ||
    typeof s.sql !== "string"
  )
    throw new Error("Unsupported snapshot or mismatched database target");
  validName(s.schema);
  return project(s.sql, target, s.schema, references);
}

// pg_get_indexdef and pg_get_constraintdef preserve predicates, expressions,
// operator classes and FK actions. Build all rows from one MVCC snapshot.
function postgresCatalog(hex: string, extended: boolean) {
  return `SELECT (pg_catalog.current_setting('server_version_num')::int/10000)::text AS version,
    c.relname AS name, c.relkind AS kind,
    CASE WHEN c.oid IS NULL THEN NULL
      WHEN c.relkind NOT IN ('r','p','v') OR c.relpersistence <> 'p'
        ${extended ? "" : "OR c.relrowsecurity OR c.relforcerowsecurity OR EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid=c.oid)"} OR c.reloptions IS NOT NULL OR c.reloftype <> 0
        OR EXISTS (SELECT FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class parent ON parent.oid=i.inhparent
                   WHERE i.inhrelid=c.oid AND (NOT c.relispartition OR parent.relnamespace<>n.oid OR i.inhdetachpending))
        OR EXISTS (SELECT FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class child ON child.oid=i.inhrelid
                   WHERE i.inhparent=c.oid AND (NOT child.relispartition OR child.relnamespace<>n.oid OR i.inhdetachpending))
        OR (c.relispartition AND (
             EXISTS (SELECT FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.conislocal)
             OR EXISTS (SELECT FROM pg_catalog.pg_attribute a
                JOIN pg_catalog.pg_inherits i ON i.inhrelid=a.attrelid
                LEFT JOIN pg_catalog.pg_attribute pa ON pa.attrelid=i.inhparent AND pa.attname=a.attname
                LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
                LEFT JOIN pg_catalog.pg_attrdef pd ON pd.adrelid=pa.attrelid AND pd.adnum=pa.attnum
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND
                (pa.attnum IS NULL OR a.attnum<>pa.attnum OR a.attnotnull<>pa.attnotnull
                 OR a.attgenerated<>pa.attgenerated OR a.attidentity<>pa.attidentity
                 OR pg_catalog.pg_get_expr(d.adbin,d.adrelid) IS DISTINCT FROM pg_catalog.pg_get_expr(pd.adbin,pd.adrelid)))))
        OR (c.relkind='v' AND EXISTS (SELECT FROM pg_catalog.pg_rewrite r JOIN pg_catalog.pg_depend dep
              ON dep.classid='pg_catalog.pg_rewrite'::regclass AND dep.objid=r.oid AND dep.refclassid='pg_catalog.pg_class'::regclass
              JOIN pg_catalog.pg_class src ON src.oid=dep.refobjid WHERE r.ev_class=c.oid AND src.relnamespace<>n.oid))
        ${extended ? "" : "OR EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)"}
        OR EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid=c.oid AND
           (contype NOT IN ('p','u','c','f','n') OR NOT convalidated OR NOT conenforced OR (condeferrable AND contype<>'f') OR connoinherit AND contype='c'))
        OR EXISTS (SELECT FROM pg_catalog.pg_constraint f JOIN pg_catalog.pg_class parent ON parent.oid=f.confrelid
                   WHERE f.conrelid=c.oid AND parent.relnamespace<>n.oid)
        OR EXISTS (SELECT FROM pg_catalog.pg_index WHERE indrelid=c.oid AND
           (NOT indisvalid OR NOT indisready OR indisreplident OR indisclustered))
      THEN NULL
      WHEN c.relkind='v' THEN pg_catalog.format('CREATE VIEW %I AS %s',c.relname,pg_catalog.pg_get_viewdef(c.oid,true))
      ELSE (CASE WHEN c.relispartition THEN
        (SELECT pg_catalog.format('CREATE TABLE %I PARTITION OF %I %s',c.relname,parent.relname,pg_catalog.pg_get_expr(c.relpartbound,c.oid))
         FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class parent ON parent.oid=i.inhparent WHERE i.inhrelid=c.oid)
      ELSE pg_catalog.format('CREATE TABLE %I (%s)',c.relname,pg_catalog.concat_ws(', ',
      (SELECT pg_catalog.string_agg(pg_catalog.format('%I %s',a.attname,COALESCE(owned.serial_type,pg_catalog.format_type(a.atttypid,a.atttypmod)))
        || CASE WHEN a.attcollation<>t.typcollation THEN ' COLLATE ' || a.attcollation::regcollation::text ELSE '' END
        || CASE WHEN a.attidentity<>'' THEN ' GENERATED ' || CASE a.attidentity WHEN 'a' THEN 'ALWAYS' ELSE 'BY DEFAULT' END ||
              ' AS IDENTITY' || (SELECT pg_catalog.format(' (START WITH %s INCREMENT BY %s MINVALUE %s MAXVALUE %s CACHE %s %sCYCLE)',
                s.seqstart,s.seqincrement,s.seqmin,s.seqmax,s.seqcache,CASE WHEN s.seqcycle THEN '' ELSE 'NO ' END)
                FROM pg_catalog.pg_sequence s WHERE s.seqrelid=pg_catalog.pg_get_serial_sequence(c.oid::regclass::text,a.attname)::regclass)
          WHEN a.attgenerated<>'' THEN ' GENERATED ALWAYS AS (' || pg_catalog.pg_get_expr(d.adbin,d.adrelid) || ') ' ||
               CASE a.attgenerated WHEN 's' THEN 'STORED' ELSE 'VIRTUAL' END
          WHEN owned.serial_type IS NOT NULL THEN ''
          WHEN d.oid IS NOT NULL THEN ' DEFAULT ' || pg_catalog.pg_get_expr(d.adbin,d.adrelid)
          ELSE '' END
        || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END, ', ' ORDER BY a.attnum)
        FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON a.atttypid=t.oid
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        -- Recognize SERIAL only with the exact owned, default-configured
        -- sequence and nextval dependency. Never inspect runtime sequence state.
        LEFT JOIN LATERAL (
          SELECT CASE t.typname WHEN 'int2' THEN 'smallserial' WHEN 'int4' THEN 'serial' WHEN 'int8' THEN 'bigserial' END AS serial_type
          FROM pg_catalog.pg_depend dep JOIN pg_catalog.pg_sequence seq ON seq.seqrelid=dep.objid
          JOIN pg_catalog.pg_class sc ON sc.oid=seq.seqrelid
          WHERE dep.classid='pg_catalog.pg_class'::regclass AND dep.refclassid=dep.classid
            AND dep.refobjid=c.oid AND dep.refobjsubid=a.attnum AND dep.deptype='a'
            AND sc.relpersistence='p' AND a.attidentity='' AND a.attgenerated='' AND a.attnotnull AND sc.relnamespace=c.relnamespace
            AND sc.relname::text=c.relname::text||'_'||a.attname::text||'_seq'
            AND seq.seqtypid=a.atttypid AND seq.seqstart=1 AND seq.seqmin=1 AND seq.seqincrement=1
            AND seq.seqcache=1 AND NOT seq.seqcycle
            AND seq.seqmax=CASE t.typname WHEN 'int2' THEN 32767 WHEN 'int4' THEN 2147483647 WHEN 'int8' THEN 9223372036854775807 END
            AND pg_catalog.pg_get_expr(d.adbin,d.adrelid)=pg_catalog.format('nextval(%L::regclass)',sc.oid::regclass::text)
        -- Extended captures track the sequence separately. A cache change
        -- must leave the underlying integer column and nextval intact.
        ) owned ON ${extended ? "false" : "true"}
        WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
      (SELECT pg_catalog.string_agg(pg_catalog.format('CONSTRAINT %I %s',k.conname,pg_catalog.pg_get_constraintdef(k.oid)),', ' ORDER BY k.conname)
       FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype<>'n'))) END)
      || CASE WHEN c.relkind='p' THEN ' PARTITION BY '||pg_catalog.pg_get_partkeydef(c.oid) ELSE '' END || ';'
      || COALESCE((SELECT pg_catalog.string_agg(pg_catalog.pg_get_indexdef(i.indexrelid)||';',' ' ORDER BY ic.relname)
        FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid
        WHERE i.indrelid=c.oid AND NOT EXISTS (SELECT FROM pg_catalog.pg_inherits inh WHERE inh.inhrelid=i.indexrelid)
          AND NOT EXISTS (SELECT FROM pg_catalog.pg_constraint p
          WHERE p.conindid=i.indexrelid AND p.contype IN ('p','u'))),'')
      END AS ddl
    FROM pg_catalog.pg_namespace n LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid
      AND c.relkind IN ('r','p','f','v','m')
    WHERE n.nspname=pg_catalog.convert_from(pg_catalog.decode('${hex}','hex'),'UTF8')
    ORDER BY c.relname COLLATE "C"`;
}

export function quote(name: string) {
  return "`" + name.replaceAll("`", "``") + "`";
}

// SHOW CREATE uses inline FULLTEXT/SPATIAL KEY syntax. Lift those declarations
// into supported standalone CREATE INDEX statements using token boundaries.
function mysqlDDL(sql: string, target: Target, name: string) {
  const tokens = tokenize(sql, target);
  const extra: string[] = [];
  let depth = 0,
    start = 0,
    table = "";
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.text === "(") depth++;
    if (t.text === ")") depth--;
    if (depth !== 1 || t.text !== ",") continue;
    const method = tokens[i + 1]?.text.toUpperCase();
    if (method !== "FULLTEXT" && method !== "SPATIAL") continue;
    if (tokens[i + 2]?.text.toUpperCase() !== "KEY")
      throw new Error("Unsupported MySQL index");
    const body = tokens[i + 4];
    if (body?.text !== "(") throw new Error("Missing MySQL index keys");
    let j = i + 4,
      n = 0;
    do {
      if (!tokens[j]) throw new Error("Incomplete MySQL index keys");
      if (tokens[j].text === "(") n++;
      if (tokens[j].text === ")") n--;
      j++;
    } while (n > 0);
    const end = tokens[j - 1].end.offset;
    extra.push(
      "CREATE " +
        method +
        " INDEX " +
        tokens[i + 3].text +
        " ON " +
        quote(name) +
        " " +
        sql.slice(body.start.offset, end),
    );
    table += sql.slice(start, t.start.offset);
    start = end;
    i = j - 1;
  }
  return [table + sql.slice(start), ...extra].join(";\n");
}

// PostgreSQL deparses a partitioned index with ON ONLY even when it is
// attached to every partition. Invalid (incompletely attached) indexes are
// rejected in postgresCatalog. Never replace this text inside literals.
function partitionIndexes(sql: string, target: Target) {
  const tokens = tokenize(sql, target);
  let result = "",
    start = 0;
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i].text === "ONLY" && tokens[i - 1].text === "ON") {
      result += sql.slice(start, tokens[i].start.offset);
      start = tokens[i].end.offset;
    }
  }
  return result + sql.slice(start);
}

// MySQL adds a redundant AS alias for every projected column. Remove only
// these aliases. Expressions, renamed projections and non-default view
// security or algorithms cannot be represented by the core AST.
function mysqlView(sql: unknown, target: Target, name: string) {
  if (
    typeof sql !== "string" ||
    !sql.startsWith("CREATE ALGORITHM=UNDEFINED DEFINER=")
  )
    throw new Error("Unsupported MySQL view settings");
  const marker = " SQL SECURITY DEFINER VIEW " + quote(name) + " AS ";
  const offset = sql.indexOf(marker);
  if (offset < 0) throw new Error("Unexpected MySQL view security or name");
  const select = sql.slice(offset + marker.length);
  const tokens = tokenize(select, target);
  let body = "",
    start = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].text.toUpperCase() === "FROM") break;
    if (tokens[i].text.toUpperCase() !== "AS") continue;
    if (
      tokens[i - 1]?.kind !== "identifier" ||
      tokens[i - 1].text !== tokens[i + 1]?.text
    )
      throw new Error("Unsupported MySQL view alias");
    body += select.slice(start, tokens[i].start.offset);
    start = tokens[++i].end.offset;
  }
  return "CREATE VIEW " + quote(name) + " AS " + body + select.slice(start);
}

/** Snapshot visible tables in one named database/schema. No user DDL is sent. */
export async function introspectSchema(
  query: CatalogQuery,
  target: Target,
  schema: string,
): Promise<SchemaSnapshot> {
  return captureSchema(query, target, schema, new Set());
}

// Only the companion catalog reader supplies inventoried trigger tables.
export async function captureSchema(
  query: CatalogQuery,
  target: Target,
  schema: string,
  triggerTables: ReadonlySet<string>,
  extended?: (inventory: string, hex: string) => ReturnType<CatalogQuery>,
): Promise<SchemaSnapshot> {
  validName(schema);
  if (!target.version) throw new Error("Explicit database version required");
  const hex = Array.from(new TextEncoder().encode(schema), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const pg = target.dialect === "postgresql";
  const inventory = pg
    ? postgresCatalog(hex, !!extended)
    : `SELECT SUBSTRING_INDEX(VERSION(),'.',2) AS version,t.TABLE_NAME AS name,
      CASE WHEN EXISTS (SELECT 1 FROM information_schema.TRIGGERS tr
              WHERE tr.EVENT_OBJECT_SCHEMA=t.TABLE_SCHEMA AND tr.EVENT_OBJECT_TABLE=t.TABLE_NAME)
           THEN 'TRIGGER'
           WHEN t.TABLE_TYPE='VIEW' AND v.CHECK_OPTION='NONE' AND v.SECURITY_TYPE='DEFINER' AND v.DEFINER=CURRENT_USER() THEN 'SIMPLE_VIEW'
           ELSE t.TABLE_TYPE END AS kind
    FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA=s.SCHEMA_NAME
    LEFT JOIN information_schema.VIEWS v ON v.TABLE_SCHEMA=t.TABLE_SCHEMA AND v.TABLE_NAME=t.TABLE_NAME
    WHERE BINARY s.SCHEMA_NAME=UNHEX('${hex}') ORDER BY BINARY t.TABLE_NAME`;
  async function capture() {
    const rows = await (extended ? extended(inventory, hex) : query(inventory));
    if (!rows.length) throw new Error("Schema not found or inaccessible");
    const parts: string[] = [];
    for (const row of rows) {
      if (row.version !== target.version)
        throw new Error("Unexpected server version");
      if (row.name === null && rows.length === 1) continue;
      validName(row.name);
      let ddl = row.ddl;
      if (
        !pg &&
        (row.kind === "BASE TABLE" ||
          (row.kind === "TRIGGER" && triggerTables.has(row.name)))
      ) {
        const result = await query(
          "SHOW CREATE TABLE " + quote(schema) + "." + quote(row.name),
        );
        if (
          result.length !== 1 ||
          result[0].Table !== row.name ||
          typeof result[0]["Create Table"] !== "string"
        )
          throw new Error("Incomplete SHOW CREATE TABLE response");
        ddl = mysqlDDL(result[0]["Create Table"], target, row.name);
      }
      if (!pg && row.kind === "SIMPLE_VIEW") {
        const result = await query(
          "SHOW CREATE VIEW " + quote(schema) + "." + quote(row.name),
        );
        if (result.length !== 1 || result[0].View !== row.name)
          throw new Error("Incomplete SHOW CREATE VIEW response");
        ddl = mysqlView(result[0]["Create View"], target, row.name);
      }
      if (typeof ddl !== "string" || !ddl.trim())
        throw new Error("Unsupported catalog object: " + row.name);
      const definition =
        pg && row.kind === "p" ? partitionIndexes(ddl, target) : ddl;
      const parsed = parse(definition, target);
      const table = parsed[0];
      if (
        table?.kind !==
          (row.kind === "v" || row.kind === "SIMPLE_VIEW"
            ? "CreateView"
            : "CreateTable") ||
        table.name.length !== 1 ||
        table.name[0] !== row.name ||
        parsed.slice(1).some((s) => s.kind !== "CreateIndex")
      )
        throw new Error("Unexpected table definition");
      parts.push(definition);
    }
    return project(parts.join(";\n"), target, schema);
  }
  const sql = await capture();
  if (!pg && (await capture()) !== sql)
    throw new Error("Schema changed during introspection");
  return {
    format: "sql-ddl-kit-diff/v1",
    schema,
    dialect: target.dialect,
    version: target.version,
    sql,
  };
}
