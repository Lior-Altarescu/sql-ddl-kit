import type { JsonSegment, JsonPath } from "./json-path.js";
export type PathExpression =
  | { kind: "Access"; segments: JsonSegment[] }
  | { kind: "Literal"; text: string }
  | { kind: "Last" }
  | { kind: "Unary"; operator: string; operand: PathExpression }
  | {
      kind: "Binary";
      operator: string;
      left: PathExpression;
      right: PathExpression;
      flags?: string;
    }
  | { kind: "Exists"; operand: PathExpression }
  | { kind: "Apply"; operand: PathExpression; segments: JsonSegment[] };
export type PathIndex =
  | { kind: "ArrayIndex"; index: number }
  | { kind: "FromEnd"; offset: number }
  | { kind: "ComputedIndex"; expression: PathExpression };
type Selection = PathIndex | { kind: "Range"; from: PathIndex; to: PathIndex };
export type AdvancedStep =
  | { kind: "Current" }
  | { kind: "Variable"; name: string }
  | { kind: "Filter"; predicate: PathExpression }
  | { kind: "Method"; name: string; args: PathExpression[] }
  | Selection
  | { kind: "Selection"; items: Selection[] };

const powers = new Map(
  [
    ["||"],
    ["&&"],
    ["==", "!=", "<>", "<", ">", "<=", ">=", "like_regex", "starts"],
    ["+", "-"],
    ["*", "/", "%"],
  ].flatMap((ops, i) => ops.map((op) => [op, i + 1] as const)),
);
function isPredicate(e: PathExpression): boolean {
  if (e.kind === "Unary")
    return e.operator === "!" || e.operator === "is unknown";
  if (e.kind === "Binary")
    return e.operator === "starts with" || powers.get(e.operator)! <= 3;
  return e.kind === "Exists";
}
export function readPath(raw: string, pg: boolean): JsonPath {
  const token =
    /"(?:[^"\\]|\\.)*"|[\p{ID_Start}_][\p{ID_Continue}$]*|\d+(?:\.\d+)?(?:e[+-]?\d+)?|\*\*|&&|\|\||==|!=|<>|<=|>=|[.@$?()[\],+*/%<>!-]/iuy;
  // These scopes are independent. A filter may contain an array subscript
  // and a subscript may itself contain a filter.
  let filters = 0,
    subscripts = 0;
  let offset = 0,
    t = "";
  function fail(): never {
    throw new SyntaxError("Invalid or unsupported JSON path at " + offset);
  }
  function next() {
    const old = t;
    while (/\s/u.test(raw[offset] ?? "")) offset++;
    token.lastIndex = offset;
    t = token.exec(raw)?.[0] ?? "";
    if (!t && offset < raw.length) fail();
    if (
      pg &&
      /^\d/.test(t) &&
      (/^0\d/.test(t) || /[a-z_]/i.test(raw[offset + t.length] ?? ""))
    )
      fail();
    offset += t.length;
    return old;
  }
  function eat(s: string) {
    if ((pg ? t.toLowerCase() : t) !== s) return false;
    next();
    return true;
  }
  function need(s: string) {
    if (!eat(s)) fail();
  }
  function key(): string {
    if (t.startsWith('"')) return JSON.parse(next());
    if (!/^[\p{ID_Start}_]/u.test(t)) fail();
    return next();
  }
  function index(depth: number): PathIndex {
    const n = () => {
      if (!/^\d+$/.test(t) || Number(t) > 0xffffffff) fail();
      return Number(next());
    };
    if (!pg)
      return eat("last")
        ? { kind: "FromEnd", offset: eat("-") ? n() : 0 }
        : { kind: "ArrayIndex", index: n() };
    subscripts++;
    const e = expr(depth);
    subscripts--;
    if (e.kind === "Last") return { kind: "FromEnd", offset: 0 };
    if (
      e.kind === "Literal" &&
      /^\d+$/.test(e.text) &&
      Number.isSafeInteger(+e.text)
    )
      return { kind: "ArrayIndex", index: +e.text };
    if (
      e.kind === "Binary" &&
      e.operator === "-" &&
      e.left.kind === "Last" &&
      e.right.kind === "Literal" &&
      /^\d+$/.test(e.right.text) &&
      Number.isSafeInteger(+e.right.text)
    )
      return { kind: "FromEnd", offset: +e.right.text };
    return { kind: "ComputedIndex", expression: e };
  }
  function steps(parts: JsonSegment[], depth: number) {
    while (t) {
      if (!pg && eat("**")) {
        if (!t || t === "**") fail();
        parts.push({ kind: "Recursive" });
      } else if (eat(".")) {
        if (pg && eat("**")) parts.push({ kind: "Recursive" });
        else if (eat("*")) parts.push({ kind: "Wildcard", on: "object" });
        else {
          const name = key();
          if (pg && eat("(")) {
            const args: PathExpression[] = [];
            if (!eat(")")) {
              do {
                args.push(expr(depth + 1));
              } while (eat(","));
              need(")");
            }
            parts.push({ kind: "Method", name, args });
          } else parts.push({ kind: "Property", name });
        }
      } else if (eat("[")) {
        if (eat("*")) parts.push({ kind: "Wildcard", on: "array" });
        else {
          const items: Selection[] = [];
          do {
            const from = index(depth + 1);
            if ((pg ? t.toLowerCase() : t) !== "to") {
              items.push(from);
              continue;
            }
            if (!pg && !/\s/.test(raw[offset - t.length - 1])) fail();
            next();
            const to = index(depth + 1);
            // Mixed bases depend on the array length and cannot be ordered here.
            if (
              !pg &&
              ((from.kind === "ArrayIndex" &&
                to.kind === "ArrayIndex" &&
                from.index > to.index) ||
                (from.kind === "FromEnd" &&
                  to.kind === "FromEnd" &&
                  from.offset < to.offset))
            )
              fail();
            items.push({ kind: "Range", from, to });
          } while (pg && eat(","));
          parts.push(
            items.length === 1 ? items[0] : { kind: "Selection", items },
          );
        }
        need("]");
      } else if (pg && eat("?")) {
        need("(");
        filters++;
        const predicate = expr(depth + 1);
        filters--;
        if (!isPredicate(predicate)) fail();
        need(")");
        parts.push({ kind: "Filter", predicate });
      } else break;
    }
  }
  // Track tree height as well as parser recursion. Left-associative chains
  // can create deeply nested output even with shallow parser calls.
  const maxDepth = 100;
  let height = 0;
  function expr(depth: number, min = 1): PathExpression {
    if (depth > maxDepth) fail();
    const parentHeight = height;
    height = 0;
    let left: PathExpression;
    if (eat("$")) {
      const segments: JsonSegment[] =
        pg && /^[\p{ID_Start}_"]/u.test(t)
          ? [{ kind: "Variable", name: key() }]
          : [{ kind: "Root" }];
      left = { kind: "Access", segments };
    } else if (!pg) return fail();
    else if (eat("@")) {
      if (!filters) fail();
      left = { kind: "Access", segments: [{ kind: "Current" }] };
    } else if (t.toLowerCase() === "last") {
      if (!subscripts) fail();
      next();
      left = { kind: "Last" };
    } else if (eat("exists")) {
      need("(");
      const operand = expr(depth + 1);
      if (isPredicate(operand)) fail();
      left = { kind: "Exists", operand };
      need(")");
    } else if (eat("(")) {
      left = expr(depth + 1);
      need(")");
      if (eat("is")) {
        need("unknown");
        if (!isPredicate(left)) fail();
        height++;
        left = { kind: "Unary", operator: "is unknown", operand: left };
      }
    } else if (["!", "+", "-"].includes(t)) {
      const operator = next(),
        operand = expr(depth + 1, 6);
      if ((operator === "!") !== isPredicate(operand)) fail();
      left = { kind: "Unary", operator, operand };
    } else if (/^["0-9]/.test(t) || ["null", "true", "false"].includes(t))
      left = { kind: "Literal", text: next() };
    else return fail();
    if (left.kind === "Access") steps(left.segments, depth);
    else {
      const segments: JsonSegment[] = [];
      steps(segments, depth);
      if (segments.length) left = { kind: "Apply", operand: left, segments };
    }
    while (pg) {
      const power = powers.get(t.toLowerCase());
      if (!power || power < min) break;
      let operator = next().toLowerCase();
      if (operator === "starts") {
        need("with");
        operator = "starts with";
      }
      height++;
      const right = expr(depth + 1, power + 1);
      const logical = power <= 2;
      if (logical !== isPredicate(left) || logical !== isPredicate(right))
        fail();
      left = { kind: "Binary", operator, left, right };
      if (operator === "like_regex" && eat("flag")) {
        if (!t.startsWith('"')) fail();
        left.flags = JSON.parse(next());
      }
    }
    if (height > maxDepth) fail();
    height = Math.max(parentHeight, height + 1);
    return left;
  }
  next();
  const mode =
    pg && /^(strict|lax)$/i.test(t)
      ? (next().toLowerCase() as "strict" | "lax")
      : undefined;
  const root = expr(0);
  if (t) fail();
  return {
    kind: "JsonPath",
    raw,
    ...(mode ? { mode } : {}),
    ...(root.kind === "Access"
      ? { segments: root.segments }
      : { segments: [], expression: root }),
  };
}
