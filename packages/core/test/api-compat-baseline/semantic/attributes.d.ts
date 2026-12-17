import type { Target } from "../dialects/index.js";
import type { DataType } from "../ast.js";
import type { Expression } from "../parser/expression.js";
import type { Issue } from "./types.js";
import type { TypedExpression } from "./validate.js";
export interface Attributes {
    domain?: import("../dialects/settings.js").Domain;
    charset?: string;
    collation?: string;
    coercibility?: number;
    unsigned?: boolean;
    zerofill?: boolean;
}
export interface ColumnInfo extends Attributes {
    table: string[];
    name: string;
    type: string;
    extension?: string;
}
export declare function attributes(target: Target, version: string): {
    increment: number;
    db: Attributes;
    connection: Attributes;
    normal: (s: string) => string;
    types: Map<string, import("../dialects/settings.js").ExtensionType & {
        extension: string;
    }> | undefined;
    typeName: (dt: DataType | string) => string;
    modes: Set<string>;
    strict: boolean;
    table: (options: Record<string, string>, issue: Issue) => Attributes;
    column: (dt: DataType | string, parent: Attributes, issue: Issue) => {
        domain?: import("../dialects/settings.js").Domain;
        charset?: string;
        collation?: string;
        coercibility?: number;
        unsigned?: boolean;
        zerofill?: boolean;
        type: string;
    };
    expression: (e: Expression, type: string | undefined, inputs: TypedExpression[], issue: Issue) => Attributes;
    assignment: (e: Expression, tree: TypedExpression, dest: Attributes & {
        type: string;
    }, isDefault: boolean, issue: Issue, risks: string[]) => void;
};
