import type { FunctionSignature } from "../semantic/registry.js";
export interface Domain {
    base: string;
    declaration: string;
    notNull: boolean;
    default?: string | null;
    checks: {
        name: string;
        expression: string;
        validated: boolean;
    }[];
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
    modifiers?: readonly (({
        min: number;
        max: number;
    } | {
        values: readonly string[];
    }) & {
        optional?: boolean;
    })[];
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
export declare function sqlModes(value?: MysqlSettings["sqlMode"]): Set<string>;
export declare const mysqlCollations: Map<string, {
    charset: string;
    maxBytes: number;
    pad: string;
}>, defaultCollations: Map<string, string>;
export declare function pgSettings(version: string, plugins?: readonly PostgresPlugin[], discovered?: boolean, extra?: readonly ExtensionType[]): {
    types: Map<string, ExtensionType & {
        extension: string;
    }>;
    collations: Map<string, string>;
    operators: string[][];
    casts: string[][];
};
