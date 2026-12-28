import type { MysqlTarget } from "sql-ddl-kit";
import {
  captureSchema,
  quote,
  validName,
  type CatalogQuery,
  type SchemaSnapshot,
} from "./introspect.js";
import { MigrationReviewError } from "./review-error.js";

const labels = {
  TRIGGER: "Trigger",
  PROCEDURE: "Procedure",
  FUNCTION: "Function",
  EVENT: "Event",
};
export interface MysqlProgram {
  kind: keyof typeof labels;
  name: string;
  create: string;
  definer: string;
  sqlMode: string;
  charset: string;
  collation: string;
  databaseCollation: string;
  timeZone?: string;
  trigger?: { table: string; timing: string; event: string; order: number };
}
export interface MysqlCatalog {
  snapshot: SchemaSnapshot;
  programs: MysqlProgram[];
}

function field(row: Record<string, unknown>, key: string) {
  const value = row[key];
  if (typeof value !== "string")
    throw new Error("Missing MySQL program metadata: " + key);
  return value;
}

// Read canonical definitions from the server, never split compound bodies on
// semicolons. The caller must have complete metadata visibility on the schema.
export async function introspectMysqlCatalog(
  query: CatalogQuery,
  target: MysqlTarget,
  schema: string,
): Promise<MysqlCatalog> {
  validName(schema);
  const db =
    "UNHEX('" +
    Array.from(new TextEncoder().encode(schema), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("") +
    "')";
  const inventory = `SELECT 'TRIGGER' AS kind, TRIGGER_NAME AS program_name, DEFINER AS owner_name,
 EVENT_OBJECT_TABLE AS relation_name, ACTION_TIMING AS timing_name, EVENT_MANIPULATION AS event_name, ACTION_ORDER AS position_no
 FROM information_schema.TRIGGERS WHERE BINARY TRIGGER_SCHEMA=${db}
 UNION ALL SELECT ROUTINE_TYPE,ROUTINE_NAME,DEFINER,NULL,NULL,NULL,NULL FROM information_schema.ROUTINES WHERE BINARY ROUTINE_SCHEMA=${db}
 UNION ALL SELECT 'EVENT',EVENT_NAME,DEFINER,NULL,NULL,NULL,NULL FROM information_schema.EVENTS WHERE BINARY EVENT_SCHEMA=${db}
 ORDER BY kind,relation_name,timing_name,event_name,position_no,program_name`;
  async function read() {
    const programs: MysqlProgram[] = [];
    for (const row of await query(inventory)) {
      const kind = field(row, "kind") as MysqlProgram["kind"];
      if (!Object.hasOwn(labels, kind))
        throw new Error("Unknown MySQL program kind");
      const name = field(row, "program_name");
      validName(name);
      const result = await query(
        "SHOW CREATE " + kind + " " + quote(schema) + "." + quote(name),
      );
      const info = result[0];
      if (result.length !== 1 || info[labels[kind]] !== name)
        throw new Error("Unexpected SHOW CREATE " + kind);
      const create = field(
        info,
        kind === "TRIGGER"
          ? "SQL Original Statement"
          : "Create " + labels[kind],
      );
      validName(create);
      const p: MysqlProgram = {
        kind,
        name,
        create,
        definer: field(row, "owner_name"),
        sqlMode: field(info, "sql_mode"),
        charset: field(info, "character_set_client"),
        collation: field(info, "collation_connection"),
        databaseCollation: field(info, "Database Collation"),
      };
      if (kind === "EVENT") p.timeZone = field(info, "time_zone");
      if (kind === "TRIGGER")
        p.trigger = {
          table: field(row, "relation_name"),
          timing: field(row, "timing_name"),
          event: field(row, "event_name"),
          order: Number(row.position_no),
        };
      programs.push(p);
    }
    return programs;
  }
  const programs = await read();
  index(programs);
  const tables = new Set(
    programs.flatMap((p) => (p.trigger ? [p.trigger.table] : [])),
  );
  const snapshot = await captureSchema(query, target, schema, tables);
  if (JSON.stringify(programs) !== JSON.stringify(await read()))
    throw new Error("MySQL programs changed during introspection");
  return { snapshot, programs };
}

// Serialize fields in a fixed order. Catalog consumers can round-trip
// definitions through JSON without depending on object key insertion order.
function definition(p: MysqlProgram | undefined) {
  return (
    p &&
    JSON.stringify([
      p.name,
      p.create,
      p.definer,
      p.sqlMode,
      p.charset,
      p.collation,
      p.databaseCollation,
      p.timeZone,
      p.trigger?.table,
      p.trigger?.timing,
      p.trigger?.event,
      p.trigger?.order,
    ])
  );
}
const identity = (p: MysqlProgram) =>
  JSON.stringify([p.kind, p.name.toLowerCase()]);
// Only accept canonical SHOW CREATE headers from the supported MySQL
// servers. A stale or edited catalog must not conceal a definer change.
// Bodies remain trusted review input and are never executed here.
function checkHeader(p: MysqlProgram) {
  validName(p.create);
  const match =
    /^CREATE DEFINER=`((?:[^`]|``)*)`@`((?:[^`]|``)*)` (TRIGGER|FUNCTION|PROCEDURE|EVENT) `((?:[^`]|``)+)`(?=[\s(])/.exec(
      p.create,
    );
  if (
    !match ||
    match[3] !== p.kind ||
    match[4].replaceAll("``", "`") !== p.name ||
    (match[1] + "@" + match[2]).replaceAll("``", "`") !== p.definer
  )
    throw new Error("MySQL program header does not match catalog metadata");
}
function index(programs: readonly MysqlProgram[]) {
  const map = new Map<string, MysqlProgram>();
  const positions = new Set<string>();
  for (const p of programs) {
    validName(p.name);
    if (!Object.hasOwn(labels, p.kind) || map.has(identity(p)))
      throw new Error("Invalid or duplicate MySQL program");
    checkHeader(p);
    if ((p.kind === "TRIGGER") !== !!p.trigger)
      throw new Error("Inconsistent MySQL trigger metadata");
    if (p.trigger) {
      const { table, timing, event, order } = p.trigger;
      const position = JSON.stringify([table, timing, event, order]);
      if (!Number.isSafeInteger(order) || order < 1 || positions.has(position))
        throw new Error("Invalid MySQL trigger order");
      positions.add(position);
    }
    map.set(identity(p), p);
  }
  return map;
}

// Review artifacts only. Execute individual definitions with the recorded
// session settings. Never concatenate or execute caller-supplied bodies here.
export function planMysqlPrograms(
  current: readonly MysqlProgram[],
  desired: readonly MysqlProgram[],
  options: { dropMissing?: boolean } = {},
) {
  const left = index(current),
    right = index(desired);
  const drops: string[] = [],
    creates: MysqlProgram[] = [];
  const groups = new Set<string>();
  const definerChanges: string[] = [];
  const group = (t: NonNullable<MysqlProgram["trigger"]>) =>
    JSON.stringify([t.table, t.timing, t.event]);
  for (const [key, p] of [...left, ...right]) {
    const next = right.get(key);
    if (!next && options.dropMissing !== true) continue;
    if (p.trigger && definition(left.get(key)) !== definition(next))
      groups.add(group(p.trigger));
  }
  // SHOW CREATE omits FOLLOWS/PRECEDES. Rebuild a changed group together
  // in ACTION_ORDER, refusing to reorder an omitted, unmanaged trigger.
  for (const [key, p] of left) {
    const next = right.get(key);
    if (next && p.definer !== next.definer)
      definerChanges.push(p.kind + " " + p.name);
    const rebuild = p.trigger && groups.has(group(p.trigger));
    if (!next && options.dropMissing !== true) {
      if (rebuild)
        throw new MigrationReviewError(
          "Incomplete MySQL trigger group",
          p.trigger!.table,
        );
      continue;
    }
    if (rebuild || definition(p) !== definition(next))
      drops.push("DROP " + p.kind + " " + quote(p.name));
  }
  for (const [key, p] of right) {
    if (
      (p.trigger && groups.has(group(p.trigger))) ||
      definition(left.get(key)) !== definition(p)
    )
      creates.push(p);
  }
  creates.sort((a, b) => (a.trigger?.order ?? 0) - (b.trigger?.order ?? 0));
  return {
    reviewOnly: true as const,
    identical: !drops.length && !creates.length,
    drops,
    creates,
    definerChanges,
  };
}

// Query the connection that will interpret raw DDL. Schema inheritance
// and a charset's default collation are different sources of information.
export async function readMysqlContext(
  query: CatalogQuery,
  target: MysqlTarget,
) {
  const rows =
    await query(`SELECT SUBSTRING_INDEX(VERSION(),'.',2) AS server_version,
 DATABASE() AS db_name,@@sql_mode AS sql_mode,@@character_set_connection AS connection_charset,
 @@collation_connection AS connection_collation,@@character_set_database AS db_charset,
 @@collation_database AS db_collation,@@default_storage_engine AS engine,
 @@default_collation_for_utf8mb4 AS utf8mb4_default,
 @@lower_case_table_names AS lower_case_table_names,@@time_zone AS time_zone,
 @@explicit_defaults_for_timestamp AS explicit_defaults_for_timestamp,
 @@sql_generate_invisible_primary_key AS generated_pk,
 @@show_gipk_in_create_table_and_information_schema AS show_generated_pk,
 @@restrict_fk_on_non_standard_key AS restrict_fk,
 @@auto_increment_increment AS id_increment,@@auto_increment_offset AS id_offset`);
  const row = rows[0];
  if (
    rows.length !== 1 ||
    row.server_version !== target.version ||
    !row.db_name
  )
    throw new Error("Select a MySQL database matching the target version");
  if (String(row.show_generated_pk) !== "1")
    throw new MigrationReviewError(
      "MySQL generated invisible keys hidden from metadata",
    );
  const charset = field(row, "db_charset"),
    collation = field(row, "db_collation");
  const defaults = await query(
    "SELECT CHARACTER_SET_NAME AS charset_name, DEFAULT_COLLATE_NAME AS default_collation FROM information_schema.CHARACTER_SETS",
  );
  const mysqlCharsetDefaultCollations: Record<string, string> =
    Object.create(null);
  for (const entry of defaults)
    mysqlCharsetDefaultCollations[field(entry, "charset_name")] = field(
      entry,
      "default_collation",
    );
  mysqlCharsetDefaultCollations.utf8mb4 = field(row, "utf8mb4_default");
  return {
    target: {
      ...target,
      sqlMode: field(row, "sql_mode"),
      characterSet: charset,
      collation,
      connectionCharacterSet: field(row, "connection_charset"),
      connectionCollation: field(row, "connection_collation"),
    },
    options: {
      mysqlTableDefaults: { charset, collation, engine: field(row, "engine") },
      mysqlCharsetDefaultCollations,
    },
    session: row,
  };
}
