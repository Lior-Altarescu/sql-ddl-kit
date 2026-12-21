import { callClauses } from "./window.js";
import type { Expression } from "sql-ddl-kit-types";
export type { Expression } from "sql-ddl-kit-types";
import { annotatePaths } from "../json-path.js";
import { subquery, queryChildren } from "./subquery.js";
import type { Stream } from "./stream.js";
import type { Dialect, Target } from "../dialects/index.js";
import { resolveDialect } from "../dialects/index.js";
import { children } from "../dependencies.js";
import { SqlSyntaxError, scan } from "../lexer.js";
import { stream } from "./stream.js";
import { sqlJson } from "./sql-json.js";
import { dataType } from "./data-type.js";
import type { DataType } from "../ast.js";

import * as pg18 from "../semantic/operators-18.js";
import * as pg19 from "../semantic/operators-19.js";

function powers(groups: string[][]) {
  return new Map(
    groups.flatMap((ops, i) => ops.map((op) => [op, i + 1] as const)),
  );
}
const comparisons = ["=", "<>", "!=", "<", ">", "<=", ">="];
const postgresPower = powers([
  ["OR"],
  ["AND"],
  ["IS", "ISNULL", "NOTNULL"],
  comparisons,
  ["LIKE", "ILIKE", "SIMILAR TO", "IN", "BETWEEN", "OVERLAPS"],
  [],
  ["+", "-"],
  ["*", "/", "%"],
  ["^"],
  ["AT TIME ZONE", "AT LOCAL"],
]);
const mysqlPower = powers([
  ["OR"],
  ["XOR"],
  ["AND", "&&"],
  ["BETWEEN"],
  [
    ...comparisons,
    "IS",
    "<=>",
    "LIKE",
    "IN",
    "REGEXP",
    "RLIKE",
    "MEMBER OF",
    "SOUNDS LIKE",
  ],
  ["|"],
  ["&"],
  ["<<", ">>"],
  ["+", "-"],
  ["*", "/", "%", "DIV", "MOD"],
  ["^"],
  [],
  ["->", "->>"],
]);
function symbols(catalog: typeof pg18) {
  return { prefix: new Set(catalog.prefix), binary: new Set(catalog.binary) };
}
const pgSymbols = new Map([
  ["18", symbols(pg18)],
  ["19", symbols(pg19)],
]);
function symbolAt(s: Stream, known: Set<string>, custom: string[]) {
  const first = s.peek()!;
  let value = first.text,
    best = value;
  const limit = Math.max(4, ...custom.map((op) => op.length));
  for (let n = 1; n < limit; n++) {
    const next = s.peek(n);
    if (
      next?.kind !== "symbol" ||
      next.start.offset !== first.start.offset + value.length
    )
      break;
    value += next.text;
    if (known.has(value) || custom.includes(value) || value === "!=")
      best = value;
  }
  return best;
}
const mysqlSymbols = new Set([...mysqlPower.keys(), "||"]);
const intervalUnit =
  /^(YEAR|QUARTER|MONTH|WEEK|DAY|HOUR|MINUTE|SECOND|MICROSECOND|YEAR_MONTH|DAY_(HOUR|MINUTE|SECOND|MICROSECOND)|HOUR_(MINUTE|SECOND|MICROSECOND)|MINUTE_(SECOND|MICROSECOND)|SECOND_MICROSECOND)$/i;
// VALUES(expr) is also a MySQL scalar function. Its table form needs ROW.
function queryStart(s: Stream, n: number, pg: boolean) {
  // A leading parenthesized arm only starts a query when followed by a
  // set operator or query tail. Preserve ordinary ((SELECT ...) + 1).
  if (s.peek(n)?.text === "(") {
    let depth = 0;
    for (let i = n; ; i++) {
      const token = s.peek(i);
      if (!token) return false;
      if (token.text === "(") depth++;
      else if (token.text === ")" && --depth === 0)
        return [
          "UNION",
          "EXCEPT",
          "INTERSECT",
          "ORDER",
          "LIMIT",
          "OFFSET",
          "FETCH",
          "FOR",
        ].includes(s.peek(i + 1)?.text.toUpperCase() ?? "");
    }
  }
  const word = s.peek(n)?.text.toUpperCase();
  return (
    word === "SELECT" ||
    word === "WITH" ||
    word === "TABLE" ||
    (word === "VALUES" && (pg || s.peek(n + 1)?.text.toUpperCase() === "ROW"))
  );
}
const maxDepth = 150;
function checkDepth(node: Expression, depth: number) {
  if (depth > maxDepth)
    throw new SqlSyntaxError("Expression nesting limit exceeded", node.start);
  for (const child of node.kind === "Subquery"
    ? queryChildren(node)
    : children(node))
    checkDepth(child, depth + 1);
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
  const pg = dialect.postgresExtensions;
  const symbols = pgSymbols.get(dialect.version);
  const prefix =
    pg && t.kind === "symbol" ? symbolAt(s, symbols!.prefix, []) : "";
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
  else if (
    (is("(") && queryStart(s, 1, pg)) ||
    ((is("EXISTS") || (pg && is("ARRAY"))) && peek(1)?.text === "(")
  )
    left = subquery(s, dialect, read);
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
    (pg && symbols!.prefix.has(prefix)) ||
    ["+", "-", "NOT", "~"].some(is) ||
    (!dialect.postgresExtensions && is("!"))
  ) {
    const operator = prefix || t.text.toUpperCase();
    for (let i = 0; i < (prefix.length || 1); i++) take();
    left = {
      kind: "Unary",
      operator,
      operand: read(
        operator === "NOT" && !dialect.modes.has("HIGH_NOT_PRECEDENCE")
          ? pg
            ? 3
            : 4
          : pg
            ? ["+", "-"].includes(operator)
              ? 11
              : 7
            : 13,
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
  } else if (!pg && is("INTERVAL")) {
    take();
    const operand = read(is("(") ? 14 : 1);
    if (operand.kind === "List") {
      left = {
        kind: "Call",
        name: ["INTERVAL"],
        args: operand.items,
        ...span(start),
      };
    } else {
      if (!intervalUnit.test(peek()?.text ?? ""))
        fail("Expected interval unit");
      left = {
        kind: "Unary",
        operator: "INTERVAL " + take().text.toUpperCase(),
        operand,
        ...span(start),
      };
    }
  } else if (
    t.kind === "number" ||
    t.kind === "string" ||
    ["TRUE", "FALSE", "NULL"].some(is)
  ) {
    left = { kind: "Literal", text: take().text, ...span(start) };
  } else if (
    t.kind === "word" &&
    ((dialect.columnAttributes && /^(?:_[a-z0-9_]+|b|x)$/i.test(t.text)) ||
      ["DATE", "TIME", "TIMESTAMP"].some(is) ||
      (dialect.typeCasts && is("INTERVAL"))) &&
    peek(1)?.kind === "string"
  ) {
    take();
    take();
    left = { kind: "Literal", text: s.source(start), ...span(start) };
  } else if (dialect.typeCasts && is("ARRAY") && peek(1)?.text === "[") {
    take();
    // PostgreSQL array_expr takes either an expression list or a list of
    // bracketed subarrays. Mixing the two syntaxes is not permitted.
    function array(level: number): Expression {
      if (level > maxDepth) fail("Expression nesting limit exceeded");
      const mark = here();
      need("[");
      const items = is("]")
        ? []
        : is("[")
          ? list(() => array(level + 1))
          : list(() => expression(s, dialect, 1, level + 1, bindings));
      need("]");
      return level === depth
        ? { kind: "Array", items, ...span(start) }
        : { kind: "Array", nested: true, items, ...span(mark) };
    }
    left = array(depth);
  } else if (
    (is("JSON_VALUE") ||
      (pg &&
        [
          "JSON_QUERY",
          "JSON_EXISTS",
          "JSON",
          "JSON_SCALAR",
          "JSON_SERIALIZE",
          "JSON_ARRAY",
          "JSON_OBJECT",
        ].some(is))) &&
    peek(1)?.text === "("
  ) {
    left = sqlJson(s, dialect, read);
    annotatePaths(left, pg, dialect.modes.has("NO_BACKSLASH_ESCAPES"));
  } else if ((is("CAST") || (!pg && is("CONVERT"))) && peek(1)?.text === "(") {
    const convert = eat("CONVERT");
    if (!convert) take();
    take();
    const operand = read();
    if (convert && eat("USING")) {
      const usingCharset = s.identifier();
      need(")");
      left = {
        kind: "Call",
        name: [t.text],
        args: [operand],
        usingCharset,
        ...span(start),
      };
    } else {
      need(convert ? "," : "AS");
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
    }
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
      const quantifier = eat("DISTINCT")
        ? "DISTINCT"
        : eat("ALL")
          ? "ALL"
          : undefined;
      if (quantifier && is("*")) fail("Expected aggregate argument");
      const star =
        name.at(-1)?.toLowerCase() === "count" && is("*") ? take() : undefined;
      const fn =
        name.length === 1 && t.kind === "word" ? name[0].toUpperCase() : "";
      let syntax: "position" | "overlay" | undefined;
      let trimDirection: "BOTH" | "LEADING" | "TRAILING" | undefined;
      let args: Expression[];
      if (star)
        args = [
          { kind: "Literal", text: "*", start: star.start, end: star.end },
        ];
      else if (extractField) args = [read()];
      else if (fn === "POSITION") {
        const needle = read(6);
        need("IN");
        args = [needle, read()];
        syntax = "position";
      } else if (fn === "TRIM") {
        const direction = (["LEADING", "TRAILING", "BOTH"] as const).find(is);
        if (direction) take();
        const first = is("FROM") ? undefined : read();
        if (eat("FROM")) {
          trimDirection = direction ?? "BOTH";
          args = first ? [first, read()] : [read()];
        } else {
          if (direction) fail("Expected FROM");
          args = [first!];
        }
      } else if (
        fn === "SUBSTRING" ||
        (!pg && ["SUBSTR", "MID"].includes(fn))
      ) {
        args = [read()];
        if (eat("FROM")) {
          args.push(read());
          if (eat("FOR")) args.push(read());
        } else if (pg && eat("FOR")) {
          const count = read();
          args.push(
            eat("FROM")
              ? read()
              : {
                  kind: "Literal",
                  text: "1",
                  start: count.start,
                  end: count.start,
                },
            count,
          );
        } else while (eat(",")) args.push(read());
      } else if (pg && fn === "OVERLAY") {
        args = [read()];
        need("PLACING");
        args.push(read());
        need("FROM");
        args.push(read());
        if (eat("FOR")) args.push(read());
        syntax = "overlay";
      } else if (!pg && ["TIMESTAMPADD", "TIMESTAMPDIFF"].includes(fn)) {
        const unit = peek();
        if (
          !unit ||
          !/^(?:SQL_TSI_)?(YEAR|QUARTER|MONTH|WEEK|DAY|HOUR|MINUTE|SECOND|MICROSECOND)$/i.test(
            unit.text,
          )
        )
          return fail("Expected timestamp unit");
        take();
        need(",");
        args = [
          {
            kind: "Literal",
            text: unit.text,
            start: unit.start,
            end: unit.end,
          },
          read(),
        ];
        need(",");
        args.push(read());
      } else args = is(")") ? [] : list(() => read());
      const aggregate = callClauses(
        s,
        dialect,
        read,
        fn,
        quantifier,
        args.length,
      );
      left = {
        kind: "Call",
        ...(aggregate ? { aggregate } : {}),
        ...(trimDirection ? { trimDirection } : {}),
        ...(syntax ? { syntax } : {}),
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
      if (left.kind === "Array") fail("Parenthesize ARRAY before subscripting");
      const mark = here();
      const lower = is(":") ? undefined : read();
      if (eat(":")) {
        const upper = is("]") ? undefined : read();
        const items = [lower, upper].filter((item) => item !== undefined);
        const index: Expression = { kind: "List", items, ...span(mark) };
        need("]");
        left = {
          kind: "Subscript",
          operand: left,
          index,
          slice: lower ? (upper ? "both" : "lower") : upper ? "upper" : "open",
          ...span(start),
        };
        continue;
      }
      need("]");
      left = {
        kind: "Subscript",
        operand: left,
        index: lower!,
        ...span(start),
      };
      annotatePaths(
        left,
        dialect.postgresExtensions,
        dialect.modes.has("NO_BACKSLASH_ESCAPES"),
      );
      continue;
    }
    if (dialect.typeCasts && peek(1)?.text === ":" && eat(":")) {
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
      (pg
        ? ["LIKE", "BETWEEN", "IN", "ILIKE", "SIMILAR"]
        : ["LIKE", "BETWEEN", "IN", "REGEXP", "RLIKE"]
      ).includes(peek(1)?.text.toUpperCase() ?? "");
    let op = peek(negated ? 1 : 0)!.text.toUpperCase();
    let width = 1;
    const custom = dialect.plugins.flatMap((p) =>
      dialect.extensions.has(p.extension)
        ? (p.operators?.map((o) => o.operator) ?? [])
        : [],
    );
    if (peek()!.kind === "symbol") {
      op = symbolAt(s, pg ? symbols!.binary : mysqlSymbols, custom);
      width = op.length;
    }
    if (pg && op === "AT" && peek(1)?.text.toUpperCase() === "TIME") {
      op = "AT TIME ZONE";
    }
    if (pg && op === "AT" && peek(1)?.text.toUpperCase() === "LOCAL")
      op = "AT LOCAL";
    if (!pg && op === "SOUNDS") op = "SOUNDS LIKE";
    if (pg && op === "SIMILAR") op = "SIMILAR TO";
    if (!pg && op === "MEMBER") op = "MEMBER OF";
    const power = pg
      ? (postgresPower.get(op) ??
        (symbols!.binary.has(op) || custom.includes(op) ? 6 : 0))
      : op === "||"
        ? dialect.modes.has("PIPES_AS_CONCAT")
          ? 12
          : 1
        : mysqlPower.get(op);
    if (!power || power < min) break;
    if (negated) take();
    while (width--) take();
    if (op === "MEMBER OF") eat("OF");
    else for (const word of op.split(" ").slice(1)) need(word);
    if (op === "ISNULL" || op === "NOTNULL" || op === "AT LOCAL") {
      left = { kind: "Unary", operator: op, operand: left, ...span(start) };
      continue;
    }
    if (op === "IS" && eat("NOT")) op = "IS NOT";
    if (dialect.distinctFrom && op.startsWith("IS") && eat("DISTINCT")) {
      need("FROM");
      op += " DISTINCT FROM";
    }
    if (pg && (op === "IS" || op === "IS NOT") && eat("JSON")) {
      op += " JSON";
      if (["OBJECT", "ARRAY", "SCALAR", "VALUE"].some(is))
        op += " " + take().text.toUpperCase();
      if (is("WITH") || is("WITHOUT")) {
        op += " " + take().text.toUpperCase() + " UNIQUE KEYS";
        need("UNIQUE");
        eat("KEYS");
      }
      left = { kind: "Unary", operator: op, operand: left, ...span(start) };
      continue;
    }
    if (pg && op === "BETWEEN") {
      if (eat("SYMMETRIC")) op += " SYMMETRIC";
      else eat("ASYMMETRIC");
    }
    if (op === "IN" && !is("(")) fail("Expected list");
    const mark = here();
    if (op === "MEMBER OF" && !is("("))
      fail("Expected JSON array in parentheses");
    const quantifier =
      (pg
        ? comparisons.includes(op) || symbols!.binary.has(op)
        : comparisons.includes(op) && queryStart(s, 2, pg)) &&
      peek(1)?.text === "("
        ? (["ANY", "ALL", "SOME"] as const).find(is)
        : undefined;
    if (quantifier) take();
    let right: Expression =
      (op === "IS" || op === "IS NOT") && is("UNKNOWN")
        ? { kind: "Literal", text: take().text, ...span(mark) }
        : read(power + 1);
    if (op.startsWith("BETWEEN")) {
      need("AND");
      right = { kind: "List", items: [right, read(power + 1)], ...span(mark) };
    }
    const escape =
      ["LIKE", "ILIKE", "SIMILAR TO"].includes(op) && eat("ESCAPE")
        ? read(power + 1)
        : undefined;
    left = {
      ...(quantifier ? { quantifier } : {}),
      ...(escape ? { escape } : {}),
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
