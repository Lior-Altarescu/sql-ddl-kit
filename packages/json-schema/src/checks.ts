import type { Expression } from "sql-ddl-kit";
import type { JsonSchema, Options, Warn } from "./model.js";

type Scalar = number | string | boolean;
type Rule = { name: string; constraint: Record<string, unknown> };

function unwrap(e: Expression): Expression {
  while (e.kind === "Group") e = e.items[0];
  return e;
}

// NULL is deliberately excluded. A CHECK passes on UNKNOWN, so e.g.
// x IN (1, NULL) cannot be tightened to enum [1].
function literal(e: Expression): Scalar | undefined {
  e = unwrap(e);
  if (e.kind === "Unary" && (e.operator === "+" || e.operator === "-")) {
    const n = literal(e.operand);
    if (typeof n === "number") return e.operator === "-" ? -n : n;
  }
  if (e.kind !== "Literal") return;
  const s = e.text;
  if (/^'(?:[^'\\]|'')*'$/s.test(s))
    return s.slice(1, -1).replaceAll("''", "'");
  if (/^(true|false)$/i.test(s)) return /^true$/i.test(s);
  if (/^\d+$/.test(s) && Number.isSafeInteger(+s)) return +s;
  if (/^\d+\.\d+$/.test(s) && s.length <= 16) return +s;
}

const reversed = new Map([
  [">", "<"],
  [">=", "<="],
  ["<", ">"],
  ["<=", ">="],
  ["=", "="],
  ["!=", "!="],
  ["<>", "<>"],
]);
const bounds = new Map([
  [">", "exclusiveMinimum"],
  [">=", "minimum"],
  ["<", "exclusiveMaximum"],
  ["<=", "maximum"],
]);

function lengthConstraint(
  op: string,
  n: number,
): Rule["constraint"] | undefined {
  if (!Number.isSafeInteger(n) || n < 0) return;
  if (op === "=") return { minLength: n, maxLength: n };
  if (op === ">=") return { minLength: n };
  if (op === ">") return { minLength: n + 1 };
  if (op === "<=") return { maxLength: n };
  if (op === "<" && n > 0) return { maxLength: n - 1 };
}

function translate(
  e: Expression,
  properties: Record<string, JsonSchema>,
  options: Options,
): Rule | undefined {
  if (e.kind !== "Binary") return;
  let { operator: op, left, right } = e;
  left = unwrap(left);
  if (op === "OR") {
    const a = translate(left, properties, options);
    const b = translate(unwrap(right), properties, options);
    if (a && b && a.name === b.name)
      return {
        name: a.name,
        constraint: { anyOf: [a.constraint, b.constraint] },
      };
    return;
  }
  if (reversed.has(op) && literal(left) !== undefined) {
    op = reversed.get(op)!;
    [left, right] = [unwrap(right), left];
  }
  const length = left.kind === "Call";
  if (left.kind === "Call") {
    const fn = left.name.join(".").toLowerCase();
    if (
      left.args.length !== 1 ||
      !(
        fn === "char_length" ||
        fn === "character_length" ||
        (fn === "length" && options.dialect === "postgresql")
      )
    )
      return;
    left = unwrap(left.args[0]);
  }
  if (left.kind !== "Reference" || left.name.length !== 1) return;
  const key = left.name[0];
  const name =
    options.dialect === "mysql" && !Object.hasOwn(properties, key)
      ? Object.keys(properties).find(
          (k) => k.toLowerCase() === key.toLowerCase(),
        )
      : key;
  if (name === undefined || !Object.hasOwn(properties, name)) return;
  const schema = properties[name];
  if (typeof schema === "boolean") return;
  const type = schema.type;
  const numeric = type === "integer" || type === "number";
  const value = literal(right);
  if (length) {
    if (type !== "string" || typeof value !== "number") return;
    const constraint = lengthConstraint(op, value);
    if (constraint) return { name, constraint };
    return;
  }
  if (
    (op === "BETWEEN" || op === "BETWEEN SYMMETRIC") &&
    numeric &&
    right.kind === "List"
  ) {
    const [minimum, maximum] = right.items.map(literal);
    if (typeof minimum === "number" && typeof maximum === "number")
      return {
        name,
        constraint:
          op === "BETWEEN SYMMETRIC" && minimum > maximum
            ? { minimum: maximum, maximum: minimum }
            : { minimum, maximum },
      };
    return;
  }
  const bound = bounds.get(op);
  if (bound && numeric && typeof value === "number")
    return { name, constraint: { [bound]: value } };

  const values =
    op === "IN" && right.kind === "List" ? right.items.map(literal) : [value];
  const expected = numeric ? "number" : type;
  if (!values.every((v) => v !== undefined && typeof v === expected)) return;
  // A MySQL string comparison can be case/accent insensitive and ignore
  // trailing spaces. An exact JSON enum would reject valid inputs.
  if (type === "string" && options.dialect === "mysql") return;
  if (op === "IN") return { name, constraint: { enum: [...new Set(values)] } };
  if (op === "=") return { name, constraint: { const: value } };
  if (op === "!=" || op === "<>")
    return { name, constraint: { not: { const: value } } };
}

// Intersect constraints without weakening type bounds, mutating caller-owned
// overrides or producing invalid empty enum arrays when two checks conflict.
function intersect(base: Record<string, any>, constraint: Rule["constraint"]) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(constraint)) {
    if (!Object.hasOwn(merged, key)) merged[key] = value;
    else if (typeof value === "number" && key !== "const")
      merged[key] = key.toLowerCase().includes("min")
        ? Math.max(merged[key], value)
        : Math.min(merged[key], value);
    else merged.allOf = [...(merged.allOf ?? []), { [key]: value }];
  }
  return merged;
}

export function applyCheck(
  tree: Expression,
  properties: Record<string, JsonSchema>,
  options: Options,
  warn: Warn,
): void {
  const e = unwrap(tree);
  if (
    e.kind === "Binary" &&
    (e.operator === "AND" ||
      (e.operator === "&&" && options.dialect === "mysql"))
  ) {
    applyCheck(e.left, properties, options, warn);
    applyCheck(e.right, properties, options, warn);
    return;
  }
  const rule = translate(e, properties, options);
  if (!rule) {
    warn(
      "UNREPRESENTABLE_CHECK",
      `CHECK at ${e.start.line}:${e.start.column} requires database validation`,
    );
    return;
  }
  properties[rule.name] = intersect(
    properties[rule.name] as Record<string, any>,
    rule.constraint,
  );
}
