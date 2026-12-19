import { type PostgresPlugin } from "./settings.js";
import type { Stream } from "../parser/stream.js";
export declare function postgresType(s: Stream, version: string, extensions: ReadonlyMap<string, string | undefined>, plugins?: readonly PostgresPlugin[], allowCollation?: boolean, discovered?: boolean, extra?: readonly import("./settings.js").ExtensionType[]): {
    name: string;
    builtIn: boolean;
    extension: string | undefined;
    collatable: boolean;
    arguments: string[];
    modifiers: string[];
    dimensions: string[];
} | {
    name: string;
    builtIn: boolean;
    arguments: string[];
    modifiers: string[];
    dimensions: string[];
    extension?: undefined;
    collatable?: undefined;
};
