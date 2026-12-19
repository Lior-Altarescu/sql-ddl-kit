import { type Attributes, type ColumnInfo } from "./attributes.js";
import { type Size } from "./size.js";
import { type Expression } from "../parser/expression.js";
import type { Target } from "../dialects/index.js";
import type { Span } from "../lexer.js";
import { type Conversion } from "./types.js";
type Context = "column" | "expression" | "generated" | "index" | "check" | "default";
export interface Diagnostic extends Span {
    severity: "error" | "warning";
    code: string;
    message: string;
    table: string;
    column?: string;
    function?: string;
    context: Context;
}
export interface InferenceOptions {
    columns?: Record<string, string>;
    parameters?: string[];
    destination?: string;
}
export interface TypedExpression extends Span, Size, Attributes {
    kind: Expression["kind"];
    name?: string;
    operator?: string;
    text?: string;
    type: string | undefined;
    children: TypedExpression[];
    convertedTo?: string;
}
export interface Inference {
    context: Context;
    table?: string;
    column?: string;
    type?: string;
    destination?: string;
    conversion?: Conversion;
    risks: string[];
    destinationSize?: Size;
    destinationAttributes?: Attributes;
    tree: TypedExpression;
}
export interface ValidationResult {
    dialect: Target["dialect"];
    version: string;
    /** False on errors, null on warnings alone, true otherwise. */
    valid: boolean | null;
    /** True when no warnings remain. Check valid separately for errors. */
    complete: boolean;
    columns: ColumnInfo[];
    expressions: Inference[];
    domainExpressions?: Inference[];
    diagnostics: Diagnostic[];
}
export type InferenceResult = Omit<ValidationResult, "expressions"> & Inference;
export declare function inferExpression(input: string | Expression, target: Target, options?: InferenceOptions): InferenceResult;
export declare function validateSchema(sql: string, target: Target): ValidationResult;
export {};
