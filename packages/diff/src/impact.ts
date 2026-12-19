import type { Constraint, CreateTable, Target } from "sql-ddl-kit";
import { planMigration, type CatalogQuery, type SchemaInput } from "./index.js";

export interface ImpactOptions {
  timeZone?: string;
  /** Exact source namespace, also used to resolve unqualified names. */
  schema: string;
  query: CatalogQuery;
  /** Inclusive reporting thresholds, not deployment permissions. */
  largeRows?: number;
  largeBytes?: number;
}

export interface TableImpact {
  table: string;
  /** Optimizer estimate. null means not available. */
  estimatedRows: string | null;
  /** Current table and index storage. MySQL can cache both statistics. */
  totalBytes: string | null;
  size: "large" | "below-threshold" | "unknown";
}

// Encode values as data regardless of SQL modes and client escape settings.
function hex(value: string) {
  if (!value || /[\0\uD800-\uDFFF]/u.test(value))
    throw new Error("Expected a nonempty namespace or table name");
  return Array.from(new TextEncoder().encode(value), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function catalog(target: Target, schema: string, names: string[]) {
  const pg = target.dialect === "postgresql";
  const value = (s: string) =>
    pg
      ? `pg_catalog.convert_from(pg_catalog.decode('${hex(s)}','hex'),'UTF8')`
      : `UNHEX('${hex(s)}')`;
  const list = names.map(value).join(",");
  // Parent-only sizes would silently undercount partitions or inheritance.
  // Leave those PostgreSQL rows unavailable instead. MySQL aggregates partitions.
  if (pg)
    return `SELECT (pg_catalog.current_setting('server_version_num')::int/10000)::text AS version,
    c.relname AS name,
    CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint::text END AS estimated_rows,
    pg_catalog.pg_total_relation_size(c.oid)::text AS total_bytes
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=${value(schema)} AND c.relname IN (${list})
      AND c.relkind='r' AND c.relpersistence='p'
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_inherits i WHERE i.inhparent=c.oid)`;
  return `SELECT SUBSTRING_INDEX(VERSION(),'.',2) AS version, TABLE_NAME AS name,
    CAST(TABLE_ROWS AS CHAR) AS estimated_rows,
    CAST(CAST(DATA_LENGTH AS DECIMAL(30))+INDEX_LENGTH AS CHAR) AS total_bytes
    FROM information_schema.TABLES
    WHERE BINARY TABLE_SCHEMA=${value(schema)} AND BINARY TABLE_NAME IN (${list})
      AND TABLE_TYPE='BASE TABLE'`;
}

function amount(value: unknown) {
  if (value === null) return null;
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value))
    throw new Error("Invalid catalog size statistic");
  return value;
}

/**
 * Compare the current footprint of affected existing tables with review
 * thresholds. Uses one read-only catalog query, never a user-table COUNT.
 * Estimates do not predict elapsed time, temporary space or lock duration.
 */
export async function assessImpact(
  before: SchemaInput,
  after: SchemaInput,
  target: Target,
  options: ImpactOptions,
) {
  const { schema, largeRows = 1_000_000, largeBytes = 1_073_741_824 } = options;
  hex(schema);
  if (!target.version)
    throw new Error("Impact analysis requires an explicit database version");
  if (typeof before !== "string" && before.schema !== schema)
    throw new Error("Snapshot and source namespace differ");
  if (![largeRows, largeBytes].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error("Expected positive safe integer thresholds");
  const plan = planMigration(before, after, target, {
    timeZone: options.timeZone,
  });
  const groups = new Set<string>();
  const created = new Set<string>();
  function record(table: string[]) {
    if (table.length > 1 && (table.length !== 2 || table[0] !== schema))
      throw new Error("Impact analysis requires a single source namespace");
    const name = table.at(-1)!;
    groups.add(name);
  }
  for (const change of plan.changes) {
    if (
      ![
        "table",
        "index",
        "column",
        "constraint",
        "partition",
        "option",
        "columnOrder",
      ].includes(change.object)
    )
      continue;
    record(change.table);
    if (change.object === "table") {
      if (change.kind === "add") created.add(change.table.at(-1)!);
      const definition = (change.after ?? change.before) as CreateTable;
      // A new child has no source rows, but its FK still touches an existing parent.
      for (const fk of [
        ...definition.constraints,
        ...definition.columns.flatMap((c) => c.constraints),
      ]) {
        if (fk.kind === "ForeignKey") record(fk.table);
      }
    }
    if (change.object === "constraint") {
      for (const key of [change.before, change.after] as (
        Constraint | undefined
      )[]) {
        if (key?.kind === "ForeignKey") record(key.table);
      }
    }
  }
  for (const name of created) groups.delete(name);
  const names = [...groups.keys()].sort();
  const found = new Map<string, Record<string, unknown>>();
  if (names.length) {
    const rows = await options.query(catalog(target, schema, names));
    for (const row of rows) {
      if (row.version !== target.version)
        throw new Error("Unexpected server version");
      if (
        typeof row.name !== "string" ||
        !groups.has(row.name) ||
        found.has(row.name)
      )
        throw new Error("Unexpected or duplicate table statistic");
      found.set(row.name, row);
    }
  }
  const tables = names.map((table): TableImpact => {
    const row = found.get(table);
    const estimatedRows = row ? amount(row.estimated_rows) : null;
    const totalBytes = row ? amount(row.total_bytes) : null;
    const large =
      (estimatedRows !== null && BigInt(estimatedRows) >= largeRows) ||
      (totalBytes !== null && BigInt(totalBytes) >= largeBytes);
    const size = large
      ? "large"
      : estimatedRows === null || totalBytes === null
        ? "unknown"
        : "below-threshold";
    return {
      table,
      estimatedRows,
      totalBytes,
      size,
    };
  });
  const status = tables.some((t) => t.size === "unknown")
    ? ("unknown" as const)
    : tables.some((t) => t.size === "large")
      ? ("elevated" as const)
      : ("review" as const);
  return { status, plan, tables, thresholds: { largeRows, largeBytes } };
}
