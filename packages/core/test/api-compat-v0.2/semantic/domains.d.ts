import type { CreateDomain } from "../ast.js";
import type { Domain, ExtensionType } from "../dialects/settings.js";
import { type Expression } from "../parser/expression.js";
export declare function declaredDomains(nodes: CreateDomain[], normal: (s: string) => string): ExtensionType[];
export declare function resolveDomain(type: string, types: ReadonlyMap<string, ExtensionType>): Domain | undefined;
export type DomainValue = string | number | boolean | null;
export declare function constant(e: Expression, value?: DomainValue): DomainValue | undefined;
export interface DomainCheckResult {
    valid: boolean | null;
    violations: string[];
    unresolved: string[];
}
export declare function checkDomainValue(domain: Domain, value: DomainValue): DomainCheckResult;
