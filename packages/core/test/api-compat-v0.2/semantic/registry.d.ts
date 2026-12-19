import { type Target } from "../dialects/index.js";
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
export declare function decodeMysqlProbe(row: string): FunctionSignature;
export declare function decodePostgresSignature(row: string): FunctionSignature;
export declare function acceptsArity(fn: FunctionSignature, n: number): boolean;
export declare function registry(target: Target): {
    version: string;
    byName: Map<string, FunctionSignature[]>;
    casts: Set<string>;
};
export declare function inOtherVersion(target: Target, name: string): boolean;
export declare function getFunctions(target: Target, name?: string): FunctionSignature[];
