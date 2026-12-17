import type { Statement } from "./ast.js";
import { type Target } from "./dialects/index.js";
export declare function generate(statements: readonly Statement[], target: Target): string;
