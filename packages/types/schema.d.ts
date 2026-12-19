import type {
  Span,
  JsonPath,
  DynamicJsonPath,
  SetSession,
  CreateDomain,
  CreateSequence,
  CreateView,
  CreateTable,
  CreateIndex,
  Constraint,
  CreateEnum,
} from "./ast.js";
export type DependencyNode = { id: number; table: string[]; name: string } & (
  | {
      kind:
        | "Column"
        | "Index"
        | "Call"
        | "Check"
        | "PrimaryKey"
        | "Unique"
        | "ForeignKey"
        | "PartitionKey"
        | "View";
    }
  | { kind: "JsonPath"; path: JsonPath }
  | { kind: "DynamicJsonPath"; path: DynamicJsonPath }
);
export interface DependencyGraph {
  nodes: DependencyNode[];
  edges: { from: number; to: number }[];
  column(table: string | string[], name: string): DependencyNode | undefined;
  dependentsOf(id: number): DependencyNode[];
  dependenciesOf(id: number): DependencyNode[];
}
export interface Schema {
  /** Extra definitions supplied by a registered schema adapter. */
  objects?: SchemaObject[];
  dependencyGraph: DependencyGraph;
  namespaces: string[];
  sessionChanges: SetSession[];
  extensions: string[];
  domains: CreateDomain[];
  views: CreateView[];
  sequences: CreateSequence[];
  tables: CreateTable[];
  indexes: CreateIndex[];
  implicitIndexes: { table: string[]; name: string; columns: string[] }[];
  relationships: (Extract<Constraint, { kind: "ForeignKey" }> & {
    from: string[];
  })[];
  types: CreateEnum[];
  getTable(name: string | string[]): CreateTable | undefined;
}
export type Context =
  "column" | "expression" | "generated" | "index" | "check" | "default";
export interface Diagnostic extends Span {
  severity: "error" | "warning";
  code: string;
  message: string;
  table: string;
  column?: string;
  function?: string;
  context: Context;
}

/** An extended database definition preserved alongside the relational model. */
export interface SchemaObject {
  object: string;
  name: string[];
  table: string[];
  /** Definition SQL. Seed statements are redacted. */
  sql: string;
  [key: string]: unknown;
}
