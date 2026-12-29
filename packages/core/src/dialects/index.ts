import type { SqlLimits } from "sql-ddl-kit-types";
export type { SqlLimits } from "sql-ddl-kit-types";
import {
  pgSettings,
  mysqlCollations,
  sqlModes,
  type PostgresPlugin,
} from "./settings.js";
import { mysql } from "./mysql.js";
import { postgresql } from "./postgresql.js";
const dialects = { mysql, postgresql };

export type Dialect = (typeof dialects)[keyof typeof dialects] &
  SqlLimits & {
    version: string;
    modes: Set<string>;
    discovered: boolean;
    catalogTypes: readonly import("./settings.js").ExtensionType[];
    plugins: readonly PostgresPlugin[];
    standardConformingStrings: boolean;
    extensions: Map<string, string | undefined>;
  };
export type Target = import("sql-ddl-kit-types").DatabaseConfig;
export function validateLimits(target: SqlLimits) {
  for (const key of ["maxInputLength", "maxTokens"] as const) {
    const limit = target[key];
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))
      throw new RangeError(`${key} must be a non-negative safe integer`);
  }
}
export function resolveDialect(target: Target): Dialect {
  const dialect = Object.hasOwn(dialects, target.dialect)
    ? dialects[target.dialect]
    : undefined;
  if (
    !dialect ||
    (target.version !== undefined &&
      !dialect.versions.some((v) => v === target.version))
  )
    throw new RangeError("Unsupported dialect or version");
  validateLimits(target);
  const pg = target.dialect === "postgresql";
  if (
    pg &&
    target.encoding &&
    !/^(UTF-?8|SQL_ASCII|EUC_(JP|CN|KR|TW|JIS_2004)|MULE_INTERNAL|LATIN([1-9]|10)|WIN(125[0-8]|866|874)|KOI8[RU]|ISO_8859_[5-8])$/i.test(
      target.encoding,
    )
  )
    throw new RangeError("Unsupported PostgreSQL server encoding");
  const modes = pg ? new Set<string>() : sqlModes(target.sqlMode);
  if (
    !pg &&
    target.divPrecisionIncrement !== undefined &&
    (!Number.isInteger(target.divPrecisionIncrement) ||
      target.divPrecisionIncrement < 0 ||
      target.divPrecisionIncrement > 30)
  )
    throw new RangeError("Invalid divPrecisionIncrement");
  const plugins = pg ? (target.plugins ?? []) : [];
  return {
    ...dialect,
    maxInputLength: target.maxInputLength ?? 16_777_216,
    maxTokens: target.maxTokens ?? 1_000_000,
    modes,
    catalogTypes: pg ? (target.catalogTypes ?? []) : [],
    discovered: pg && !!target.catalogCollations,
    plugins,
    standardConformingStrings:
      !pg || target.standardConformingStrings !== false,
    extensions: new Map(
      (target.dialect === "postgresql" ? (target.extensions ?? []) : []).map(
        (name) => [name, plugins.find((p) => p.extension === name)?.schema],
      ),
    ),
    version: target.version ?? dialect.versions[dialect.versions.length - 1],
  };
}

export type MysqlTarget = Extract<Target, { dialect: "mysql" }>;
export type PostgresTarget = Extract<Target, { dialect: "postgresql" }>;

export interface MysqlCollation {
  name: string;
  charset: string;
  maxBytes: number;
  pad: string;
}

export interface PostgresCollation {
  name: string;
  encoding: string | undefined;
  /** These properties are available when using a discovered catalog. */
  schema?: string;
  visible?: boolean;
  deterministic?: boolean;
}

export type RegisteredExtensionType = import("./settings.js").ExtensionType & {
  extension: string;
};

export function getExtensionTypes(
  target: PostgresTarget,
): RegisteredExtensionType[] {
  const { version, plugins } = resolveDialect(target);
  return structuredClone([
    ...pgSettings(version, plugins, !!target.catalogCollations).types.values(),
  ]);
}
export function getCollations(target: MysqlTarget): MysqlCollation[];
export function getCollations(target: PostgresTarget): PostgresCollation[];
export function getCollations(
  target: Target,
): MysqlCollation[] | PostgresCollation[];
export function getCollations(
  target: Target,
): MysqlCollation[] | PostgresCollation[] {
  const { version } = resolveDialect(target);
  if (target.dialect === "mysql")
    return [...mysqlCollations].map(([name, info]) => ({ name, ...info }));
  if (target.catalogCollations)
    return structuredClone(target.catalogCollations);
  const collations = new Map(pgSettings(version).collations);
  for (const name of target.collations ?? []) collations.set(name, "");
  return [...collations].map(([name, encoding]) => ({
    name,
    encoding: encoding || undefined,
  }));
}
