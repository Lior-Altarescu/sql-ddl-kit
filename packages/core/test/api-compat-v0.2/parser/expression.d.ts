import { type JsonPath, type DynamicJsonPath } from "../json-path.js";
import type { Stream } from "./stream.js";
import type { Dialect, Target } from "../dialects/index.js";
import { type Span } from "../lexer.js";
import type { DataType } from "../ast.js";
export type Expression = Span & {
    jsonPaths?: JsonPath[];
    dynamicPaths?: DynamicJsonPath[];
} & ({
    kind: "Case";
    subject?: Expression;
    branches: {
        when: Expression;
        then: Expression;
    }[];
    otherwise?: Expression;
} | {
    kind: "Collate";
    operand: Expression;
    collation: string[];
} | {
    kind: "Parameter";
    text: string;
} | {
    kind: "Subscript";
    operand: Expression;
    index: Expression;
} | {
    kind: "Literal";
    text: string;
} | {
    kind: "Reference";
    name: string[];
    quoted?: boolean;
} | {
    kind: "Call";
    name: string[];
    args: Expression[];
    extractField?: string;
    usingCharset?: string;
} | {
    kind: "Unary";
    operator: string;
    operand: Expression;
} | {
    kind: "Binary";
    operator: string;
    left: Expression;
    right: Expression;
} | {
    kind: "Group";
    items: Expression[];
} | {
    kind: "List";
    items: Expression[];
} | {
    kind: "Array";
    items: Expression[];
} | {
    kind: "Cast";
    operand: Expression;
    dataType: DataType;
    array?: boolean;
});
export declare function expression(s: Stream, dialect: Dialect, min?: number, depth?: number, bindings?: boolean): Expression;
export declare function parseExpression(sql: string, target: Target): Expression;
