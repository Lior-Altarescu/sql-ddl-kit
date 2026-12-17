import type { Stream } from "../parser/stream.js";
export declare function mysqlType(s: Stream): {
    name: string;
    builtIn: boolean;
    arguments: string[];
    modifiers: string[];
    dimensions: string[];
};
