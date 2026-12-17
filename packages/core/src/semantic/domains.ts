import type { CreateDomain } from "../ast.js";
import type { Domain, ExtensionType } from "../dialects/settings.js";
import { parseExpression, type Expression } from "../parser/expression.js";

export function declaredDomains(
  nodes: CreateDomain[],
  normal: (s: string) => string,
): ExtensionType[] {
  return nodes.map(({ name, dataType, constraints }) => {
    const base = normal(dataType.name);
    return {
      name: name.at(-1)!,
      schema: name.at(-2) ?? "public",
      visible: name.length === 1 || name[0] === "public",
      kind: "d",
      domain: {
        base,
        declaration:
          base +
          (dataType.arguments.length
            ? "(" + dataType.arguments.join(",") + ")"
            : ""),
        notNull: constraints.some((c) => c.kind === "NotNull"),
        default: constraints.find((c) => c.kind === "Default")?.expression,
        checks: constraints.flatMap((c) =>
          c.kind === "Check"
            ? [
                {
                  name: c.name ?? name.at(-1) + "_check",
                  expression: c.expression,
                  validated: true,
                },
              ]
            : [],
        ),
      },
    };
  });
}

export function resolveDomain(
  type: string,
  types: ReadonlyMap<string, ExtensionType>,
): Domain | undefined {
  const seen = new Set<string>();
  let result: Domain | undefined;
  for (let d = types.get(type)?.domain; d; d = types.get(type)?.domain) {
    if (seen.has(type)) throw new RangeError("Cyclic domain " + type);
    seen.add(type);
    result = {
      ...d,
      notNull: d.notNull || !!result?.notNull,
      default: result?.default ?? d.default,
      checks: [...d.checks, ...(result?.checks ?? [])],
    };
    type = d.base;
  }
  return result;
}

export type DomainValue = string | number | boolean | null;
// SQL NULL satisfies a CHECK. undefined means this expression needs the server.
export function constant(e: Expression, value?: DomainValue): DomainValue | undefined {
  if (e.kind === "Group") return constant(e.items[0], value);
  if (e.kind === "Reference" && e.name.join(".") === "value") return value;
  if (e.kind === "Literal") {
    const s = e.text;
    if (/^null$/i.test(s)) return null;
    if (/^'.*'$/s.test(s)) return s.slice(1, -1).replaceAll("''", "'");
    if (/^\d+$/.test(s) && Number.isSafeInteger(+s)) return +s;
  }
  if (
    e.kind === "Cast" &&
    /^(numeric|integer|text)$/i.test(e.dataType.name) &&
    !e.dataType.arguments.length
  ) {
    const x = constant(e.operand, value);
    if (
      x === null ||
      typeof x ===
        (e.dataType.name.toLowerCase() === "text" ? "string" : "number")
    )
      return x;
  }
  if (e.kind === "Unary" && e.operator === "-") {
    const x = constant(e.operand, value);
    if (typeof x === "number") return -x;
  }
  if (
    e.kind === "Call" &&
    ["length", "char_length"].includes(e.name.join(".")) &&
    e.args.length === 1
  ) {
    const x = constant(e.args[0], value);
    if (typeof x === "string") return [...x].length;
    if (x === null) return null;
  }
  if (e.kind !== "Binary") return;
  const a = constant(e.left, value),
    op = e.operator;
  if (op === "BETWEEN" && e.right.kind === "List") {
    const [lo, hi] = e.right.items.map((i) => constant(i, value));
    if (
      typeof a === "number" &&
      typeof lo === "number" &&
      typeof hi === "number"
    )
      return a >= lo && a <= hi;
    if (a === null) return null;
  }
  const b = constant(e.right, value);
  if (op === "AND" && (a === false || b === false)) return false;
  if (op === "OR" && (a === true || b === true)) return true;
  if (a === undefined || b === undefined) return;
  if (op === "IS" || op === "IS NOT") return (a === b) === (op === "IS");
  if (a === null || b === null) return null;
  if (typeof a !== typeof b) return;
  if (op === "=") return a === b;
  if (op === "<>" || op === "!=") return a !== b;
  if (op === "AND") return a && b;
  if (op === "OR") return a || b;
  if (typeof a === "number" && typeof b === "number") {
    if (op === ">") return a > b;
    if (op === "<") return a < b;
    if (op === ">=") return a >= b;
    if (op === "<=") return a <= b;
  }
}

export interface DomainCheckResult {
  valid: boolean | null;
  violations: string[];
  unresolved: string[];
}

export function checkDomainValue(domain: Domain, value: DomainValue): DomainCheckResult {
  const violations: string[] = [],
    unresolved: string[] = [];
  if (value === null && domain.notNull) violations.push("NOT NULL");
  for (const check of domain.checks) {
    let result;
    try {
      result = constant(
        parseExpression(check.expression, { dialect: "postgresql" }),
        value,
      );
    } catch {
      result = undefined;
    }
    if (result === false) violations.push(check.name);
    else if (result !== true && result !== null) unresolved.push(check.name);
  }
  return {
    valid: violations.length ? false : unresolved.length ? null : true,
    violations,
    unresolved,
  };
}
