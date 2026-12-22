import {
  SqlSyntaxError,
  type Span,
  type Token,
  type Position,
} from "../lexer.js";
export type Stream = ReturnType<typeof stream>;
export function stream(
  sql: string,
  { tokens, eof }: { tokens: Token[]; eof: Position },
  normalizeIdentifier: (text: string) => string,
) {
  let i = 0;
  const here = () => tokens[i]?.start ?? eof;
  const span = (start: Span["start"]) => ({ start, end: tokens[i - 1].end });
  const fail = (message: string): never => {
    throw new SqlSyntaxError(message, here());
  };
  const is = (s: string) => tokens[i]?.text.toUpperCase() === s;
  const eat = (s: string) => {
    if (!is(s)) return false;
    i++;
    return true;
  };
  const need = (s: string) => {
    if (!eat(s)) fail("Expected " + s);
  };
  function identifier() {
    const t = tokens[i];
    if (t?.kind === "identifier") {
      if (t.text.length === 2) fail("Empty identifier");
      i++;
      return t.text.slice(1, -1).replaceAll(t.text[0].repeat(2), t.text[0]);
    }
    if (t?.kind !== "word") return fail("Expected identifier");
    i++;
    return normalizeIdentifier(t.text);
  }
  function list<T>(read: () => T) {
    const items = [read()];
    while (eat(",")) items.push(read());
    return items;
  }
  function qualified() {
    const parts = [identifier()];
    while (eat(".")) parts.push(identifier());
    return parts;
  }
  function keys() {
    need("(");
    const names = list(identifier);
    need(")");
    return names;
  }
  // Expressions stay source-exact. Only commas at the current depth separate arguments.
  function raw() {
    const first = i,
      stack: string[] = [];
    while (i < tokens.length) {
      if (is(";")) break;
      if (!stack.length && (is(")") || is(","))) break;
      if (is("(")) stack.push(")");
      else if (is("[")) stack.push("]");
      else if (is(")") || is("]")) {
        if (stack.pop() !== tokens[i].text) fail("Mismatched delimiter");
      }
      i++;
    }
    if (stack.length) fail("Expected " + stack.at(-1));
    if (i === first) fail("Expected expression");
    return sql.slice(tokens[first].start.offset, tokens[i - 1].end.offset);
  }
  const source = (start: Span["start"]) =>
    sql.slice(start.offset, tokens[i - 1].end.offset);
  const peek = (ahead = 0): Token | undefined => tokens[i + ahead];
  const take = () => tokens[i++];
  return {
    visibilityGuard: () =>
      /\/\*!(80000|80023)\s+$/i.exec(
        sql.slice(tokens[i - 1].end.offset, here().offset),
      )?.[1],
    here,
    span,
    fail,
    is,
    eat,
    need,
    identifier,
    list,
    qualified,
    keys,
    raw,
    source,
    peek,
    take,
  };
}
