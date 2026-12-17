import { type Span, type Token, type Position } from "../lexer.js";
export type Stream = ReturnType<typeof stream>;
export declare function stream(sql: string, { tokens, eof }: {
    tokens: Token[];
    eof: Position;
}, normalizeIdentifier: (text: string) => string): {
    here: () => Position;
    span: (start: Span["start"]) => {
        start: Position;
        end: Position;
    };
    fail: (message: string) => never;
    is: (s: string) => boolean;
    eat: (s: string) => boolean;
    need: (s: string) => void;
    identifier: () => string;
    list: <T>(read: () => T) => T[];
    qualified: () => string[];
    keys: () => string[];
    raw: (argument?: boolean) => string;
    group: () => string;
    source: (start: Span["start"]) => string;
    peek: (ahead?: number) => Token | undefined;
    take: () => Token;
};
