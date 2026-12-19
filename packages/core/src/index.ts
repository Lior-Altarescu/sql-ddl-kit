export { parse } from "./parser/statements.js";
export {
  tokenize,
  SqlSyntaxError,
  type Span,
  type Token,
  type Position,
} from "./lexer.js";
export type {
  Target,
  MysqlTarget,
  PostgresTarget,
  MysqlCollation,
  PostgresCollation,
  RegisteredExtensionType,
} from "./dialects/index.js";
export type {
  Constraint,
  DataType,
  Column,
  PartitionBound,
  PartitionDefinition,
  PartitionKeys,
  PartitionBy,
  CreateTable,
  DropTable,
  ColumnPosition,
  AlterAction,
  AlterTable,
  DdlOptions,
  CreateExtension,
  AlterExtension,
  DropExtension,
  SetSession,
  Statement,
  IndexPart,
  CreateIndex,
  DropIndex,
  Truncate,
  Namespace,
  CreateEnum,
  DropType,
  RenameTable,
  CreateDomain,
  AddEnumValue,
  AlterSequence,
  CreateSequence,
  CreateView,
  DropObject,
} from "./ast.js";
export { parseExpression, type Expression } from "./parser/expression.js";
export { generate } from "./generate.js";
export { buildSchema, type Schema, type DependencyGraph } from "./schema.js";
export { parseJsonPath, type JsonPath, type JsonSegment } from "./json-path.js";
export type { DependencyNode } from "./dependencies.js";
export { resolveJsonPath, type DynamicJsonPath } from "./json-path.js";
export type { PathExpression, PathIndex } from "./path-expression.js";
export {
  validateSchema,
  type Diagnostic,
  type ValidationResult,
} from "./semantic/validate.js";
export { getFunctions, type FunctionSignature } from "./semantic/registry.js";
export {
  inferExpression,
  type TypedExpression,
  type Inference,
  type InferenceOptions,
  type InferenceResult,
} from "./semantic/validate.js";
export type { Size } from "./semantic/size.js";
export type { Conversion } from "./semantic/types.js";
export type {
  PostgresPlugin,
  ExtensionType,
  MysqlSettings,
  PostgresSettings,
} from "./dialects/settings.js";
export type { Attributes, ColumnInfo } from "./semantic/attributes.js";
export { getExtensionTypes, getCollations } from "./dialects/index.js";
export {
  postgresCatalogSQL,
  discoverPostgresCatalog,
  postgresTarget,
  type PostgresManifest,
  type PostgresCatalogClient,
} from "./catalog.js";
export {
  checkDomainValue,
  type DomainCheckResult,
  type DomainValue,
} from "./semantic/domains.js";
export type { Domain } from "./dialects/settings.js";
export type * from "sql-ddl-kit-types";
export { DDLKit } from "./kit.js";
