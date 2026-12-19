import { type PostgresPlugin } from "../dialects/settings.js";
export declare function normalize(name: string, pg: boolean): string;
export type Conversion = "exact" | "implicit" | "assignment" | "explicit" | "runtime" | "incompatible" | "unknown";
export type Issue = (code: string, message: string, warning?: boolean) => void;
export declare function rules(pg: boolean, version: string, extensions: string[], plugins?: readonly PostgresPlugin[], discovered?: boolean, types?: ReadonlyMap<string, import("../dialects/settings.js").ExtensionType>): {
    conversion: (from: string | undefined, to: string) => Conversion;
    common: (types: (string | undefined)[], issue: Issue) => string | undefined;
    operator: (op: string, left: string | undefined, right: string | undefined, issue: Issue, restricted: boolean, convert?: (i: number, t: string) => void) => string | undefined;
    rank: (arg: string, p: string) => 0 | 1 | 3 | 4 | 8 | 6 | 10 | -1 | 100 | 99;
    castImmutable: (from: string, to: string, enumerated: boolean) => boolean;
};
export declare function literalType(text: string, pg: boolean): string | undefined;
export declare function mysqlCall(name: string, args: (string | undefined)[], sample: string | undefined, common: ReturnType<typeof rules>["common"], issue: Issue): string | undefined;
