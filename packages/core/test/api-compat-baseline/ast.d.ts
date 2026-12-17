import type { Setting } from "./dialects/session.js";
import type { Expression } from "./parser/expression.js";
import type { Span } from "./lexer.js";
type Node<K extends string> = Span & {
    kind: K;
};
export type Constraint = ({
    kind: "Comment";
    text: string;
} | {
    kind: "OnUpdate";
    tree: Expression;
} | {
    kind: "Index";
    columns: string[];
    parts?: IndexPart[];
    unique: boolean;
    indexName?: string;
} | {
    kind: "PrimaryKey" | "Unique";
    columns: string[];
} | {
    kind: "ForeignKey";
    columns: string[];
    table: string[];
    references: string[];
    actions: string;
} | {
    kind: "Check";
    enforced?: boolean;
    expression: string;
    tree: Expression;
} | {
    kind: "Default";
    expression: string;
    tree: Expression;
} | {
    kind: "Identity";
    generation: "always" | "by default";
    options: string;
} | {
    kind: "Generated";
    expression: string;
    tree: Expression;
    storage: "stored" | "virtual" | null;
} | {
    kind: "NotNull" | "Null" | "AutoIncrement";
}) & Span & {
    name?: string;
    notValid?: boolean;
};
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
    constraints: Constraint[];
};
export type PartitionBound = {
    kind: "default";
} | {
    kind: "range";
    from: Expression[];
    to: Expression[];
} | {
    kind: "list";
    values: Expression[];
} | {
    kind: "hash";
    modulus: number;
    remainder: number;
} | {
    kind: "lessThan";
    values: Expression[];
};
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
    partitionOf?: {
        parent: string[];
        bound: PartitionBound;
    };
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
export type ColumnPosition = {
    first: true;
} | {
    after: string;
};
export type AlterAction = Span & ({
    kind: "AlterType";
    name: string;
    dataType: DataType;
    using?: Expression;
} | {
    kind: "ModifyColumn";
    column: Column;
    position?: ColumnPosition;
} | {
    kind: "ChangeColumn";
    name: string;
    column: Column;
    position?: ColumnPosition;
} | {
    kind: "RenameConstraint" | "RenameIndex";
    name: string;
    to: string;
} | {
    kind: "DropKey";
    key: "INDEX" | "FOREIGN KEY" | "CHECK" | "PRIMARY KEY";
    name: string;
} | {
    kind: "SetSchema";
    schema: string;
} | {
    kind: "ValidateConstraint";
    name: string;
} | {
    kind: "DropExpression" | "DropIdentity";
    name: string;
    ifExists: boolean;
} | {
    kind: "SetDefault";
    name: string;
    tree: Expression;
} | {
    kind: "DropDefault" | "SetNotNull" | "DropNotNull";
    name: string;
} | {
    kind: "AddColumn";
    column: Column;
    ifNotExists: boolean;
    position?: ColumnPosition;
} | {
    kind: "AddConstraint";
    constraint: Constraint;
} | {
    kind: "DropColumn" | "DropConstraint";
    name: string;
    ifExists: boolean;
    behavior: string | null;
} | {
    kind: "RenameColumn";
    name: string;
    to: string;
} | {
    kind: "RenameTable";
    to: string[];
});
export type AlterTable = Node<"AlterTable"> & {
    only?: boolean;
    name: string[];
    ifExists: boolean;
    actions: AlterAction[];
};
export type CreateExtension = Node<"CreateExtension"> & {
    name: string;
    ifNotExists: boolean;
    schema?: string;
    version?: string;
    cascade: boolean;
};
export type DropExtension = Node<"DropExtension"> & {
    name: string;
    ifExists: boolean;
    behavior: string | null;
};
export type SetSession = Node<"SetSession"> & Setting & {
    sql: string;
};
export type Statement = SetSession | CreateExtension | DropExtension | CreateTable | DropTable | AlterTable | CreateIndex | DropIndex | Truncate | Namespace | CreateEnum | DropType | RenameTable | CreateDomain | CreateSequence | CreateView | DropObject;
export type IndexPart = ({
    name: string;
    expression?: never;
    prefix?: number;
} | {
    name: null;
    expression: Expression;
}) & {
    order: string | null;
    operatorClass?: string[];
};
export type CreateIndex = Node<"CreateIndex"> & {
    name: string[];
    table: string[];
    unique: boolean;
    ifNotExists: boolean;
    method?: string;
    options?: {
        name: string;
        value: string;
    }[];
    fulltext?: boolean;
    inline?: boolean;
    columns: IndexPart[];
    where?: Expression;
};
export type DropIndex = Node<"DropIndex"> & {
    name: string[];
    table?: string[];
    ifExists: boolean;
};
export type Truncate = Node<"Truncate"> & {
    names: string[][];
    identity: string | null;
    behavior: string | null;
};
export type Namespace = Node<"CreateSchema" | "DropSchema" | "CreateDatabase" | "DropDatabase"> & {
    name: string;
    conditional: boolean;
    behavior?: string;
};
export type CreateEnum = Node<"CreateEnum"> & {
    name: string[];
    values: string[];
};
export type DropType = Node<"DropType"> & {
    name: string[];
    ifExists: boolean;
};
export type RenameTable = Node<"RenameTable"> & {
    name: string[];
    to: string[];
};
export type CreateDomain = Node<"CreateDomain"> & {
    name: string[];
    dataType: DataType;
    constraints: Constraint[];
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
