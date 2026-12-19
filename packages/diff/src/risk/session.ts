import type { Target } from "sql-ddl-kit";
import type { CatalogQuery } from "../introspect.js";

/** Read the actual session. Existing table engines and character sets belong to the table catalog. */
export async function readRiskContext(
  target: Target,
  query: CatalogQuery,
): Promise<{ target: Target; options: { timeZone?: string } }> {
  const mysql = target.dialect === "mysql";
  const rows = await query(
    mysql
      ? "SELECT SUBSTRING_INDEX(VERSION(),'.',2) AS version, @@SESSION.sql_mode AS setting"
      : "SELECT (pg_catalog.current_setting('server_version_num')::int/10000)::text AS version, pg_catalog.current_setting('TimeZone') AS setting",
  );
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !target.version ||
    row.version !== target.version ||
    typeof row.setting !== "string" ||
    (!mysql && !row.setting.trim())
  )
    throw new Error(
      "Expected one session setting from the requested database version",
    );
  if (mysql)
    return { target: { ...target, sqlMode: row.setting }, options: {} };
  return { target, options: { timeZone: row.setting } };
}
