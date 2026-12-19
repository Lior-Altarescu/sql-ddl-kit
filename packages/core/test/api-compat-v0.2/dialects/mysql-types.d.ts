import type { Stream } from "../parser/stream.js";
export declare function mysqlSpatialType(type: string): boolean;
export declare function mysqlCollation(s: Stream, modifiers: string[]): void;
export declare function mysqlType(s: Stream): {
    name: string;
    builtIn: boolean;
    arguments: string[];
    modifiers: string[];
    dimensions: string[];
};
