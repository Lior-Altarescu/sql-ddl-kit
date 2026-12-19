export type Position = { offset: number; line: number; column: number };
export type Span = { start: Position; end: Position };
export type Token = Span & {
  kind: "word" | "identifier" | "string" | "number" | "symbol";
  text: string;
};
export type Setting = {
  key:
    | "sql_mode"
    | "div_precision_increment"
    | "standard_conforming_strings"
    | "search_path"
    | "names";
  schemas?: string[];
  value: string;
  collation?: string;
};
export type Expression = Span & {
  jsonPaths?: JsonPath[];
  dynamicPaths?: DynamicJsonPath[];
} & (
    | {
        kind: "Case";
        subject?: Expression;
        branches: { when: Expression; then: Expression }[];
        otherwise?: Expression;
      }
    | { kind: "Collate"; operand: Expression; collation: string[] }
    | { kind: "Parameter"; text: string }
    | { kind: "Subscript"; operand: Expression; index: Expression }
    | { kind: "Literal"; text: string }
    | { kind: "Reference"; name: string[]; quoted?: boolean }
    | {
        kind: "Call";
        name: string[];
        args: Expression[];
        extractField?: string;
        usingCharset?: string;
      }
    | { kind: "Unary"; operator: string; operand: Expression }
    | { kind: "Binary"; operator: string; left: Expression; right: Expression }
    | { kind: "Group"; items: Expression[] }
    | { kind: "List"; items: Expression[] }
    | { kind: "Array"; items: Expression[] }
    | { kind: "Cast"; operand: Expression; dataType: DataType; array?: boolean }
  );
export type PathExpression =
  | { kind: "Access"; segments: JsonSegment[] }
  | { kind: "Literal"; text: string }
  | { kind: "Last" }
  | { kind: "Unary"; operator: string; operand: PathExpression }
  | {
      kind: "Binary";
      operator: string;
      left: PathExpression;
      right: PathExpression;
      flags?: string;
    }
  | { kind: "Exists"; operand: PathExpression }
  | { kind: "Apply"; operand: PathExpression; segments: JsonSegment[] };
export type PathIndex =
  | { kind: "ArrayIndex"; index: number }
  | { kind: "FromEnd"; offset: number }
  | { kind: "ComputedIndex"; expression: PathExpression };
export type PathSelection =
  PathIndex | { kind: "Range"; from: PathIndex; to: PathIndex };
export type AdvancedStep =
  | { kind: "Current" }
  | { kind: "Variable"; name: string }
  | { kind: "Filter"; predicate: PathExpression }
  | { kind: "Method"; name: string; args: PathExpression[] }
  | PathSelection
  | { kind: "Selection"; items: PathSelection[] };
export type JsonSegment =
  | { kind: "Root" }
  | { kind: "Property"; name: string }
  | AdvancedStep
  | { kind: "Wildcard"; on: "array" | "object" }
  | { kind: "Recursive" }
  | { kind: "KeyOrIndex"; value: string };
export type JsonPath = {
  kind: "JsonPath";
  raw: string;
  mode?: "strict" | "lax";
  expression?: PathExpression;
  segments: JsonSegment[];
};
export type DynamicJsonPath = {
  kind: "DynamicJsonPath";
  format: "path" | "key" | "keys";
  argument: number;
  count?: number;
};
type Node<K extends string> = Span & { kind: K };
export type Constraint = (
  | { kind: "Comment"; text: string }
  | { kind: "OnUpdate"; tree: Expression }
  | {
      kind: "Index";
      columns: string[];
      parts?: IndexPart[];
      unique: boolean;
      indexName?: string;
      fulltext?: boolean;
      spatial?: boolean;
      parser?: string;
      mysqlBtree?: boolean;
      indexComment?: string;
      invisible?: boolean;
    }
  | {
      kind: "PrimaryKey" | "Unique";
      columns: string[];
      usingIndex?: string;
      deferrable?: boolean;
      initiallyDeferred?: boolean;
      attachedTo?: string[];
    }
  | {
      kind: "ForeignKey";
      columns: string[];
      table: string[];
      references: string[];
      actions: string;
      deferrable?: boolean;
      initiallyDeferred?: boolean;
    }
  | {
      kind: "Check";
      noInherit?: boolean;
      enforced?: boolean;
      expression: string;
      tree: Expression;
    }
  | { kind: "Default"; expression: string; tree: Expression }
  | { kind: "Identity"; generation: "always" | "by default"; options: string }
  | {
      kind: "Generated";
      expression: string;
      tree: Expression;
      storage: "stored" | "virtual" | null;
    }
  | { kind: "NotNull" | "Null" | "AutoIncrement" }
) &
  Span & { name?: string; notValid?: boolean };
export type DataType = Node<"DataType"> & {
  name: string;
  builtIn: boolean;
  extension?: string;
  collatable?: boolean;
  arguments: string[];
  modifiers: string[];
  dimensions: string[];
};
export type Column = Node<"Column"> & {
  name: string;
  dataType: DataType;
  visibility?: "visible" | "invisible";
  constraints: Constraint[];
};
export type PartitionBound =
  | { kind: "default" }
  | { kind: "range"; from: Expression[]; to: Expression[] }
  | { kind: "list"; values: Expression[] }
  | { kind: "hash"; modulus: number; remainder: number }
  | { kind: "lessThan"; values: Expression[] };
export type PartitionDefinition = {
  name: string;
  bound?: PartitionBound;
  options: Record<string, string>;
  subpartitions?: PartitionDefinition[];
};
export type PartitionKeys = {
  strategy: "range" | "list" | "hash" | "key";
  keys: Expression[];
  operatorClasses?: (string[] | null)[];
  linear?: boolean;
  columns?: boolean;
  algorithm?: number;
  count?: number;
};
export type PartitionBy = PartitionKeys & {
  subpartition?: PartitionKeys;
  partitions?: PartitionDefinition[];
};
export type CreateTable = Node<"CreateTable"> & {
  partitionBy?: PartitionBy;
  mysqlLike?: string[];
  /** PostgreSQL LIKE with defaults, checks and generated expressions. */
  likeWithDefaultsAndConstraints?: string[];
  /** Local PostgreSQL PARTITION OF declarations, before inheritance. */
  partitionOverrides?: { column?: string; constraint: Constraint }[];
  partitionOf?: { parent: string[]; bound: PartitionBound };
  name: string[];
  temporary: boolean;
  ifNotExists: boolean;
  columns: Column[];
  constraints: Constraint[];
  options: Record<string, string>;
};
export type DropTable = Node<"DropTable"> & {
  names: string[][];
  ifExists: boolean;
  behavior: string | null;
  temporary: boolean;
};
export type ColumnPosition = { first: true } | { after: string };
export type AlterAction = Span &
  (
    | {
        kind: "AlterType";
        name: string;
        dataType: DataType;
        using?: Expression;
      }
    | { kind: "ModifyColumn"; column: Column; position?: ColumnPosition }
    | {
        kind: "ChangeColumn";
        name: string;
        column: Column;
        position?: ColumnPosition;
      }
    | { kind: "RenameConstraint" | "RenameIndex"; name: string; to: string }
    | {
        kind: "DropKey";
        key: "INDEX" | "FOREIGN KEY" | "CHECK" | "PRIMARY KEY";
        name: string;
      }
    | { kind: "SetSchema"; schema: string }
    | { kind: "ValidateConstraint"; name: string }
    | {
        kind: "DropExpression" | "DropIdentity";
        name: string;
        ifExists: boolean;
      }
    | {
        kind: "AddIdentity";
        name: string;
        identity: Extract<Constraint, { kind: "Identity" }>;
      }
    | {
        kind: "SetIdentity";
        name: string;
        generation?: "always" | "by default";
        options: Record<string, string>;
      }
    | { kind: "SetDefault"; name: string; tree: Expression }
    | { kind: "DropDefault" | "SetNotNull" | "DropNotNull"; name: string }
    | {
        kind: "AddColumn";
        column: Column;
        ifNotExists: boolean;
        position?: ColumnPosition;
      }
    | { kind: "AddConstraint"; constraint: Constraint }
    | {
        kind: "DropColumn" | "DropConstraint";
        name: string;
        ifExists: boolean;
        behavior: string | null;
      }
    | { kind: "RenameColumn"; name: string; to: string }
    | { kind: "RenameTable"; to: string[] }
  );
export interface DdlOptions {
  algorithm?: "DEFAULT" | "INSTANT" | "INPLACE" | "COPY";
  lock?: "DEFAULT" | "NONE" | "SHARED" | "EXCLUSIVE";
}
export type AlterTable = Node<"AlterTable"> &
  DdlOptions & {
    only?: boolean;
    name: string[];
    ifExists: boolean;
    actions: AlterAction[];
    options?: Record<string, string>;
    partitionBy?: PartitionBy | null;
    partitionLink?: { child: string[]; bound: PartitionBound | null };
  };
export type CreateExtension = Node<"CreateExtension"> & {
  name: string;
  ifNotExists: boolean;
  schema?: string;
  version?: string;
  cascade: boolean;
};
export type AlterExtension = Node<"AlterExtension"> & {
  name: string;
  /** Omitted UPDATE TO clause delegates version selection to the server. */
  version?: string;
};
export type DropExtension = Node<"DropExtension"> & {
  name: string;
  ifExists: boolean;
  behavior: string | null;
};
export type SetSession = Node<"SetSession"> & Setting & { sql: string };
export type Statement =
  | SetSession
  | CreateExtension
  | AlterExtension
  | DropExtension
  | CreateTable
  | DropTable
  | AlterTable
  | CreateIndex
  | (Node<"AttachIndexPartition"> & { name: string[]; child: string[] })
  | DropIndex
  | Truncate
  | Namespace
  | AddEnumValue
  | CreateEnum
  | DropType
  | RenameTable
  | CreateDomain
  | AlterSequence
  | CreateSequence
  | CreateView
  | DropObject;
export type IndexPart = (
  | { name: string; expression?: never; prefix?: number }
  | { name: null; expression: Expression }
) & { order: string | null; operatorClass?: string[] };
export type CreateIndex = Node<"CreateIndex"> &
  DdlOptions & {
    only?: boolean;
    attachedTo?: string[];
    concurrently?: boolean;
    name: string[];
    table: string[];
    unique: boolean;
    ifNotExists: boolean;
    method?: string;
    options?: { name: string; value: string }[];
    fulltext?: boolean;
    spatial?: boolean;
    parser?: string;
    mysqlBtree?: boolean;
    indexComment?: string;
    invisible?: boolean;
    inline?: boolean;
    columns: IndexPart[];
    where?: Expression;
  };
export type DropIndex = Node<"DropIndex"> &
  DdlOptions & {
    concurrently?: boolean;
    name: string[];
    table?: string[];
    ifExists: boolean;
  };
export type Truncate = Node<"Truncate"> & {
  names: string[][];
  identity: string | null;
  behavior: string | null;
};
export type Namespace = Node<
  "CreateSchema" | "DropSchema" | "CreateDatabase" | "DropDatabase"
> & { name: string; conditional: boolean; behavior?: string };
export type AddEnumValue = Node<"AddEnumValue"> & {
  name: string[];
  value: string;
  before?: string;
};
export type CreateEnum = Node<"CreateEnum"> & {
  name: string[];
  values: string[];
};
export type DropType = Node<"DropType"> & { name: string[]; ifExists: boolean };
export type RenameTable = Node<"RenameTable"> & {
  name: string[];
  to: string[];
};
export type CreateDomain = Node<"CreateDomain"> & {
  name: string[];
  dataType: DataType;
  constraints: Constraint[];
};
export type AlterSequence = Node<"AlterSequence"> & {
  name: string[];
  options: string[];
};
export type CreateSequence = Node<"CreateSequence"> & {
  name: string[];
  ifNotExists: boolean;
  options: string[];
};
export type CreateView = Node<"CreateView"> & {
  name: string[];
  replace: boolean;
  columns: string[][];
  from: string[];
  where?: Expression;
};
export type DropObject = Node<"DropView" | "DropSequence" | "DropDomain"> & {
  behavior?: string;
  name: string[];
  ifExists: boolean;
};
export {};
