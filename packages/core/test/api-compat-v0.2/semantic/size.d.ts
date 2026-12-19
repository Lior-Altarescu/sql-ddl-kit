import type { Expression } from "../parser/expression.js";
import type { TypedExpression } from "./validate.js";
export interface Size {
    length?: number;
    precision?: number;
    scale?: number;
}
export declare function declaredSize(type: string | undefined, args: string[], pg: boolean): Size;
export declare function modifiers(type?: string): string[];
export declare function expressionSize(e: Expression, type: string | undefined, inputs: TypedExpression[], pg: boolean, increment?: number): Size;
export declare function assignmentRisks(source: TypedExpression, destination: string, size: Size): string[];
