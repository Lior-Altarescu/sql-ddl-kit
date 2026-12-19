import { type AdvancedStep, type PathExpression } from "./path-expression.js";
import type { Target } from "./dialects/index.js";
import type { Expression } from "./parser/expression.js";
export type JsonSegment = {
    kind: "Root";
} | {
    kind: "Property";
    name: string;
} | AdvancedStep | {
    kind: "Wildcard";
    on: "array" | "object";
} | {
    kind: "Recursive";
} | {
    kind: "KeyOrIndex";
    value: string;
};
export type JsonPath = {
    kind: "JsonPath";
    raw: string;
    mode?: "strict" | "lax";
    expression?: PathExpression;
    segments: JsonSegment[];
};
export declare function parseJsonPath(raw: string, target: Target): JsonPath;
export type DynamicJsonPath = {
    kind: "DynamicJsonPath";
    format: "path" | "key" | "keys";
    argument: number;
    count?: number;
};
export declare function resolveJsonPath(spec: DynamicJsonPath, value: string | number | string[], target: Target): JsonPath;
export declare function annotatePaths(e: Expression, pg: boolean, noEscapes?: boolean): void;
