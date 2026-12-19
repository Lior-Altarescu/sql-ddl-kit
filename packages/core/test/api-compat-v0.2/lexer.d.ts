import { type Target, type Dialect } from "./dialects/index.js";
export type Position = {
    offset: number;
    line: number;
    column: number;
};
export type Span = {
    start: Position;
    end: Position;
};
export type Token = Span & {
    kind: "word" | "identifier" | "string" | "number" | "symbol";
    text: string;
};
export declare class SqlSyntaxError extends SyntaxError {
    readonly position: Position;
    constructor(message: string, position: Position);
}
export declare function scan(sql: string, dialect: Dialect): {
    tokens: Token[];
    eof: {
        offset: number;
        line: number;
        column: number;
    };
};
export declare function tokenize(sql: string, target: Target): Token[];
