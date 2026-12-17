import {
  annotatePaths,
  type JsonPath,
  type DynamicJsonPath,
} from "../json-path.js";
import type { Stream } from "./stream.js";
import type { Dialect, Target } from "../dialects/index.js";
import { resolveDialect } from "../dialects/index.js";
import { children } from "../dependencies.js";
import { SqlSyntaxError, scan, type Span } from "../lexer.js";
import { stream } from "./stream.js";
import { dataType } from "./data-type.js";
import type { DataType } from "../ast.js";
export type Expression = Span & {
  jsonPaths?: JsonPath[];
  dynamicPaths?: DynamicJsonPath[];
} & (
    | {
        kind: "Case";
        subject?: Expression;
        branches: { when: Expression; then: Expression }[];
        otherwise?: Expression;
      }
    | { kind: "Collate"; operand: Expression; collation: string[] }
    | { kind: "Parameter"; text: string }
    | { kind: "Subscript"; operand: Expression; index: Expression }
    | { kind: "Literal"; text: string }
    | { kind: "Reference"; name: string[]; quoted?: boolean }
    | {
        kind: "Call";
        name: string[];
        args: Expression[];
        extractField?: string;
        usingCharset?: string;
      }
    | { kind: "Unary"; operator: string; operand: Expression }
    | { kind: "Binary"; operator: string; left: Expression; right: Expression }
    | { kind: "Group"; items: Expression[] }
    | { kind: "List"; items: Expression[] }
    | { kind: "Array"; items: Expression[] }
    | { kind: "Cast"; operand: Expression; dataType: DataType; array?: boolean }
  );
const precedence = new Map(
  [
    ["OR"],
    ["AND"],
    ["=", "<>", "!=", "<", ">", "<=", ">=", "IS", "LIKE", "IN", "BETWEEN"],
    ["||", "->", "->>", "<<", ">>", "&", "|"],
    ["+", "-"],
    ["*", "/", "%"],
    ["^"],
  ].flatMap((ops, i) => ops.map((op) => [op, i + 1] as const)),
);
const postgresOperators = new Set([
  "#>",
  "#>>",
  "@>",
  "<@",
  "?",
  "?|",
  "?&",
  "@?",
  "@@",
  "#-",
  "<->",
  "<=>",
  "<#>",
  "<+>",
  "<~>",
  "<%>",
]);
const maxDepth = 150;
function checkDepth(node: Expression, depth: number) {
  if (depth > maxDepth)
    throw new SqlSyntaxError("Expression nesting limit exceeded", node.start);
  for (const child of children(node)) checkDepth(child, depth + 1);
}

export function expression(
  s: Stream,
  dialect: Dialect,
  min = 1,
  depth = 0,
  bindings = false,
): Expression {
  const { peek, take, here, span, need, eat, is, qualified, list, fail } = s;
  if (depth > maxDepth) fail("Expression nesting limit exceeded");
  const start = here(),
    t = peek();
  const read = (power = 1) =>
    expression(s, dialect, power, depth + 1, bindings);
  let left: Expression;
  if (!t) return fail("Expected expression");
  if (
    bindings &&
    dialect.postgresExtensions &&
    is("$") &&
    peek(1)?.start.offset === t.end.offset &&
    /^[1-9][0-9]*$/.test(peek(1)?.text ?? "")
  ) {
    take();
    left = { kind: "Parameter", text: "$" + take().text, ...span(start) };
  } else if (bindings && !dialect.postgresExtensions && eat("?"))
    left = { kind: "Parameter", text: "?", ...span(start) };
  else if (eat("CASE")) {
    const subject = is("WHEN") ? undefined : read();
    const branches = [];
    do {
      need("WHEN");
      const when = read();
      need("THEN");
      branches.push({ when, then: read() });
    } while (is("WHEN"));
    const otherwise = eat("ELSE") ? read() : undefined;
    need("END");
    left = { kind: "Case", subject, branches, otherwise, ...span(start) };
  } else if (
    ["+", "-", "NOT", "~"].some(is) ||
    (!dialect.postgresExtensions && is("!"))
  ) {
    const operator = take().text.toUpperCase();
    left = {
      kind: "Unary",
      operator,
      operand: read(
        operator === "NOT" && !dialect.modes.has("HIGH_NOT_PRECEDENCE") ? 3 : 8,
      ),
      ...span(start),
    };
  } else if (eat("(")) {
    const items = list(() => read());
    need(")");
    left = {
      kind: items.length === 1 ? "Group" : "List",
      items,
      ...span(start),
    };
  } else if (
    t.kind === "number" ||
    t.kind === "string" ||
    ["TRUE", "FALSE", "NULL"].some(is)
  ) {
    left = { kind: "Literal", text: take().text, ...span(start) };
  } else if (
    t.kind === "word" &&
    ((dialect.columnAttributes && /^_[a-z0-9_]+$/i.test(t.text)) ||
      ["DATE", "TIME", "TIMESTAMP"].some(is) ||
      (dialect.typeCasts && is("INTERVAL"))) &&
    peek(1)?.kind === "string"
  ) {
    take();
    take();
    left = { kind: "Literal", text: s.source(start), ...span(start) };
  } else if (dialect.typeCasts && is("ARRAY") && peek(1)?.text === "[") {
    take();
    take();
    const items = is("]") ? [] : list(() => read());
    need("]");
    left = { kind: "Array", items, ...span(start) };
  } else if (is("CAST") && peek(1)?.text === "(") {
    take();
    take();
    const operand = read();
    need("AS");
    const mark = here();
    let type: DataType;
    if (dialect.arrayCast && (is("SIGNED") || is("UNSIGNED"))) {
      take();
      eat("INTEGER");
      type = {
        kind: "DataType",
        name: s.source(mark),
        arguments: [],
        modifiers: [],
        dimensions: [],
        builtIn: true,
        ...span(mark),
      };
    } else type = dataType(s, dialect, false);
    const array = dialect.arrayCast && eat("ARRAY");
    need(")");
    left = {
      kind: "Cast",
      operand,
      dataType: type,
      ...(array ? { array } : {}),
      ...span(start),
    };
  } else {
    if (
      t.kind === "symbol" ||
      [
        "WHEN",
        "THEN",
        "ELSE",
        "SELECT",
        "FROM",
        "WHERE",
        "AND",
        "OR",
        "AS",
        "IN",
        "IS",
        "BETWEEN",
        "LIKE",
        ...(dialect.postgresExtensions || peek(1)?.text !== "("
          ? ["DEFAULT"]
          : []),
        "PRIMARY",
      ].some(is)
    )
      fail("Expected expression");
    const name = qualified();
    if (eat("(")) {
      let extractField: string | undefined;
      if (
        name.length === 1 &&
        t.kind === "word" &&
        name[0].toUpperCase() === "EXTRACT" &&
        peek(1)?.text.toUpperCase() === "FROM"
      ) {
        if (peek()?.kind !== "word" && peek()?.kind !== "string")
          fail("Expected date field");
        extractField = take().text;
        need("FROM");
      }
      const star =
        name.at(-1)?.toLowerCase() === "count" && is("*") ? take() : undefined;
      const args: Expression[] = star
        ? [{ kind: "Literal", text: "*", start: star.start, end: star.end }]
        : extractField
          ? [read()]
          : is(")")
            ? []
            : list(() => read());
      const usingCharset =
        !dialect.postgresExtensions &&
        name.length === 1 &&
        name[0].toUpperCase() === "CONVERT" &&
        args.length === 1 &&
        eat("USING")
          ? s.identifier()
          : undefined;
      need(")");
      left = {
        kind: "Call",
        ...(usingCharset ? { usingCharset } : {}),
        name,
        args,
        ...(extractField ? { extractField } : {}),
        ...span(start),
      };
      annotatePaths(
        left,
        dialect.postgresExtensions,
        dialect.modes.has("NO_BACKSLASH_ESCAPES"),
      );
    } else
      left = {
        kind: "Reference",
        name,
        quoted: t.kind === "identifier",
        ...span(start),
      };
  }
  // Postfix and left-associative operators grow the tree without recursion.
  let chain = 0;
  while (peek()) {
    if (chain++ > maxDepth) fail("Expression nesting limit exceeded");
    if (eat("COLLATE")) {
      const collation = qualified();
      left = { kind: "Collate", operand: left, collation, ...span(start) };
      continue;
    }
    if (dialect.postgresExtensions && eat("[")) {
      const index = read();
      need("]");
      left = { kind: "Subscript", operand: left, index, ...span(start) };
      annotatePaths(
        left,
        dialect.postgresExtensions,
        dialect.modes.has("NO_BACKSLASH_ESCAPES"),
      );
      continue;
    }
    if (dialect.typeCasts && eat(":")) {
      need(":");
      left = {
        kind: "Cast",
        operand: left,
        dataType: dataType(s, dialect, false),
        ...span(start),
      };
      continue;
    }
    const negated =
      is("NOT") &&
      ["LIKE", "BETWEEN", "IN"].includes(peek(1)?.text.toUpperCase() ?? "");
    let op = peek(negated ? 1 : 0)!.text.toUpperCase(),
      width = 1;
    const custom = dialect.plugins.flatMap((p) =>
      dialect.extensions.has(p.extension)
        ? (p.operators?.map((o) => o.operator) ?? [])
        : [],
    );
    if (!negated && peek()?.kind === "symbol")
      for (
        let n = Math.max(2, ...custom.map((o) => o.length - 1));
        n > 0;
        n--
      ) {
        if (peek(n) && peek(n)!.end.offset - peek()!.start.offset === n + 1) {
          const combined = Array.from(
            { length: n + 1 },
            (_, i) => peek(i)!.text,
          ).join("");
          if (
            (!dialect.postgresExtensions && ["<=>", "&&"].includes(combined)) ||
            custom.includes(combined) ||
            precedence.has(combined) ||
            (dialect.postgresExtensions && postgresOperators.has(combined))
          ) {
            op = combined;
            width = n + 1;
            break;
          }
        }
      }
    const power =
      !dialect.postgresExtensions && op === "<=>"
        ? 3
        : !dialect.postgresExtensions && op === "&&"
          ? 2
          : !dialect.postgresExtensions && ["DIV", "MOD"].includes(op)
            ? 6
            : !dialect.postgresExtensions && op === "XOR"
              ? 1.5
              : dialect.postgresExtensions &&
                  (postgresOperators.has(op) || custom.includes(op))
                ? 4
                : op === "||" && !dialect.typeCasts
                  ? dialect.modes.has("PIPES_AS_CONCAT")
                    ? 8
                    : 1
                  : precedence.get(op);
    if (!power || power < min) break;
    if (negated) take();
    while (width--) take();
    if (op === "IS" && eat("NOT")) op = "IS NOT";
    if (dialect.distinctFrom && op.startsWith("IS") && eat("DISTINCT")) {
      need("FROM");
      op += " DISTINCT FROM";
    }
    if (op === "IN" && !is("(")) fail("Expected list");
    const mark = here();
    let right = read(power < 2 ? power + 0.5 : power + 1);
    if (op === "BETWEEN") {
      need("AND");
      right = { kind: "List", items: [right, read(power + 1)], ...span(mark) };
    }
    left = {
      kind: "Binary",
      operator: (negated ? "NOT " : "") + op,
      left,
      right,
      ...span(start),
    };
    annotatePaths(
      left,
      dialect.postgresExtensions,
      dialect.modes.has("NO_BACKSLASH_ESCAPES"),
    );
  }

  // Mixed chains can be deeper than either local guard. Short inputs cannot
  // contain enough operators to exceed the limit.
  if (depth === 0 && left.end.offset - start.offset > maxDepth)
    checkDepth(left, 0);
  return left;
}
export function parseExpression(sql: string, target: Target) {
  const dialect = resolveDialect(target),
    s = stream(sql, scan(sql, dialect), dialect.normalizeIdentifier);
  const result = expression(s, dialect, 1, 0, true);
  if (s.peek()) s.fail("Unexpected expression token");
  return result;
}
