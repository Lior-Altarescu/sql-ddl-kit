import { type Target } from "../dialects/index.js";
import type { Statement } from "../ast.js";
export declare function parse(sql: string, target: Target): Statement[];
