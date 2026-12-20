import type { Target, Schema, Constraint } from "sql-ddl-kit";
export type JsonSchema = boolean | Record<string, any>;
export type Warn = (code: string, message: string) => void;
export type Options = Target & JsonSchemaOptions;
export interface JsonSchemaOptions {
  mode?: "select" | "insert" | "update";
  draft?: "2020-12" | "7";
  serialization?: {
    bigint?: "string" | "integer";
    decimal?: "string" | "number";
    binary?: "base64" | "hex";
    tinyint1?: "integer" | "boolean";
    dates?: "iso" | "string";
  };
  typeMappings?: Record<string, JsonSchema>;
  overrides?: Record<string, JsonSchema>;
  jsonColumns?: "permissive" | "inferred" | "explicit";
  relationships?: "flat" | "nested";
  includeIdentity?: boolean;
  /** Include original generation SQL and current column dependencies on read schemas. */
  includeGeneratedExpressions?: boolean;
}
export interface Diagnostic {
  severity: "warning";
  code: string;
  table: string;
  column?: string;
  message: string;
}
export type Document = Record<string, any> & {
  type: "object";
  properties: Record<string, JsonSchema>;
  additionalProperties: false;
  required?: string[];
};
export interface Result {
  schemas: Record<string, Document>;
  diagnostics: Diagnostic[];
  relationships: Schema["relationships"];
  indexes: Schema["indexes"];
  implicitIndexes: Schema["implicitIndexes"];
  keys: Record<string, Constraint[]>;
}
