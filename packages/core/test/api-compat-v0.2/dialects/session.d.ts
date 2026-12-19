import type { Dialect, Target } from "./index.js";
export type Setting = {
    key: "sql_mode" | "div_precision_increment" | "standard_conforming_strings" | "search_path" | "names";
    schemas?: string[];
    value: string;
    collation?: string;
};
export declare function setting(parts: string[], pg: boolean): Setting | undefined;
export declare function lexicalSetting(d: Dialect, s: Setting): void;
export declare function withSetting(target: Target, s: Setting): Target;
