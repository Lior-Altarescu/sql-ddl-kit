import mysql from "./mysql-settings.js";
import pg18 from "./postgres-18-settings.js";
import pg19 from "./postgres-19-settings.js";
import type { FunctionSignature } from "../semantic/registry.js";
export interface Domain {
  base: string;
  declaration: string;
  notNull: boolean;
  default?: string | null;
  checks: { name: string; expression: string; validated: boolean }[];
}
export interface ExtensionType {
  labels?: readonly string[];
  domain?: Domain;
  modifierInput?: string;
  schema?: string;
  visible?: boolean;
  hasModifiers?: boolean;
  kind?: string;
  name: string;
  collatable?: boolean;
  // Positional integer modifiers, e.g. vector(1536).
  modifiers?: readonly ((
    { min: number; max: number } | { values: readonly string[] }
  ) & { optional?: boolean })[];
}
export interface PostgresPlugin {
  extension: string;
  version?: string;
  schema?: string;
  types: readonly ExtensionType[];
  functions?: readonly Omit<FunctionSignature, "extension">[];
  operators?: readonly {
    operator: string;
    schema?: string;
    visible?: boolean;
    left: string;
    right: string;
    result: string;
    immutable: boolean;
  }[];
  casts?: readonly {
    from: string;
    to: string;
    context: "implicit" | "assignment" | "explicit";
    immutable: boolean;
  }[];
}
export interface PostgresSettings {
  catalogTypes?: readonly ExtensionType[];
  catalogCollations?: import("../catalog.js").PostgresManifest["collations"];
  extensions?: readonly string[];
  plugins?: readonly PostgresPlugin[];
  encoding?: string;
  collation?: string;
  collations?: readonly string[];
  standardConformingStrings?: boolean;
}
export interface MysqlSettings {
  sqlMode?: string | readonly string[];
  characterSet?: string;
  collation?: string;
  connectionCharacterSet?: string;
  connectionCollation?: string;
  divPrecisionIncrement?: number;
}
const defaults =
  "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION";
const supported = new Set(
  "ALLOW_INVALID_DATES ANSI ANSI_QUOTES ERROR_FOR_DIVISION_BY_ZERO HIGH_NOT_PRECEDENCE IGNORE_SPACE NO_AUTO_VALUE_ON_ZERO NO_BACKSLASH_ESCAPES NO_DIR_IN_CREATE NO_ENGINE_SUBSTITUTION NO_UNSIGNED_SUBTRACTION NO_ZERO_DATE NO_ZERO_IN_DATE ONLY_FULL_GROUP_BY PAD_CHAR_TO_FULL_LENGTH PIPES_AS_CONCAT REAL_AS_FLOAT STRICT_ALL_TABLES STRICT_TRANS_TABLES TIME_TRUNCATE_FRACTIONAL TRADITIONAL".split(
    " ",
  ),
);
export function sqlModes(value: MysqlSettings["sqlMode"] = defaults) {
  const modes = new Set(
    (typeof value === "string" ? value.split(",") : value)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  );
  for (const mode of modes)
    if (!supported.has(mode))
      throw new RangeError("Unknown MySQL SQL mode " + mode);
  if (modes.has("ANSI"))
    for (const mode of [
      "REAL_AS_FLOAT",
      "PIPES_AS_CONCAT",
      "ANSI_QUOTES",
      "IGNORE_SPACE",
      "ONLY_FULL_GROUP_BY",
    ])
      modes.add(mode);
  if (modes.has("TRADITIONAL"))
    for (const mode of [
      "STRICT_TRANS_TABLES",
      "STRICT_ALL_TABLES",
      "NO_ZERO_IN_DATE",
      "NO_ZERO_DATE",
      "ERROR_FOR_DIVISION_BY_ZERO",
      "NO_ENGINE_SUBSTITUTION",
    ])
      modes.add(mode);
  return modes;
}
export const mysqlCollations = new Map<
    string,
    { charset: string; maxBytes: number; pad: string }
  >(),
  defaultCollations = new Map<string, string>();
for (const line of mysql.split("\n")) {
  const [charset, name, def, max, pad] = line.split("\t");
  mysqlCollations.set(name, { charset, maxBytes: +max, pad });
  if (def === "1") defaultCollations.set(charset, name);
}
function pgCatalog(rows: string) {
  const operators: string[][] = [],
    casts: string[][] = [];
  const types = new Map<string, ExtensionType & { extension: string }>(),
    collations = new Map<string, string>();
  for (const line of rows.split("\n")) {
    const [kind, a, b, c, d] = line.split("\t");
    if (kind === "O") operators.push(line.split("\t").slice(1));
    if (kind === "A") casts.push(line.split("\t").slice(1));
    if (kind === "C") collations.set(a, b);
    if (kind === "T")
      types.set(b, {
        extension: a,
        name: b,
        collatable: c === "1",
        ...(d === "1"
          ? {
              modifiers: [
                {
                  min: 1,
                  max: b === "sparsevec" ? 1000000000 : 16000,
                  optional: true,
                },
              ],
            }
          : {}),
      });
  }
  return { types, collations, operators, casts };
}
const pgCatalogs = new Map([
  ["18", pgCatalog(pg18)],
  ["19", pgCatalog(pg19)],
]);
export function pgSettings(
  version: string,
  plugins: readonly PostgresPlugin[] = [],
  discovered = false,
  extra: readonly ExtensionType[] = [],
) {
  const base = pgCatalogs.get(version)!;
  if (!plugins.length && !discovered && !extra.length) return base;
  const types = new Map(discovered ? [] : base.types);
  for (const plugin of [
    ...plugins,
    { extension: "", schema: undefined, types: extra },
  ])
    for (const t of plugin.types) {
      const schema = t.schema ?? plugin.schema ?? "public";
      const key = t.visible === false ? schema + "." + t.name : t.name;
      const existing = types.get(key);
      if (existing && existing.extension !== plugin.extension)
        throw new RangeError("Conflicting extension type " + t.name);
      types.set(key, {
        ...t,
        schema: t.schema ?? plugin.schema,
        extension: plugin.extension,
      });
    }
  return { ...base, types };
}
