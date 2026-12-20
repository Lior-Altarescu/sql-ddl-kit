export type SqlLimits = {
  /** Maximum input length in UTF-16 code units, including whitespace and comments. */
  maxInputLength?: number;
  /** Maximum number of SQL tokens across the input, excluding comments and whitespace. */
  maxTokens?: number;
};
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
  catalogCollations?: PostgresManifest["collations"];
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
  types?: ExtensionType[];
  extensions: (PostgresPlugin & { version: string })[];
}
export interface FunctionSignature {
  schema?: string;
  visible?: boolean;
  name: string;
  kind: "scalar" | "aggregate" | "window" | "procedure" | "internal" | "table";
  generated: "allowed" | "disallowed" | "unknown";
  minArgs: number;
  maxArgs: number | null;
  arities?: number[];
  step?: number;
  parameters?: string[];
  variadic?: string;
  returns?: string;
  sampleReturnType?: string;
  volatility?: "immutable" | "stable" | "volatile";
  extension?: string;
  returnsSet?: boolean;
}
export type MySQLConfig = MysqlSettings &
  SqlLimits & { dialect: "mysql"; version?: "8.4" | "9.7" | "26.7" | "26.10" };
export type PostgreSQLConfig = PostgresSettings &
  SqlLimits & { dialect: "postgresql"; version?: "18" | "19" };
export type DatabaseConfig = MySQLConfig | PostgreSQLConfig;
export type Dialect = DatabaseConfig["dialect"];
