import type { JsonSegment, JsonPath } from "./json-path.js";
export type PathExpression = {
    kind: "Access";
    segments: JsonSegment[];
} | {
    kind: "Literal";
    text: string;
} | {
    kind: "Last";
} | {
    kind: "Unary";
    operator: string;
    operand: PathExpression;
} | {
    kind: "Binary";
    operator: string;
    left: PathExpression;
    right: PathExpression;
    flags?: string;
} | {
    kind: "Exists";
    operand: PathExpression;
} | {
    kind: "Apply";
    operand: PathExpression;
    segments: JsonSegment[];
};
export type PathIndex = {
    kind: "ArrayIndex";
    index: number;
} | {
    kind: "FromEnd";
    offset: number;
} | {
    kind: "ComputedIndex";
    expression: PathExpression;
};
type Selection = PathIndex | {
    kind: "Range";
    from: PathIndex;
    to: PathIndex;
};
export type AdvancedStep = {
    kind: "Current";
} | {
    kind: "Variable";
    name: string;
} | {
    kind: "Filter";
    predicate: PathExpression;
} | {
    kind: "Method";
    name: string;
    args: PathExpression[];
} | Selection | {
    kind: "Selection";
    items: Selection[];
};
export declare function readPath(raw: string, pg: boolean): JsonPath;
export {};
