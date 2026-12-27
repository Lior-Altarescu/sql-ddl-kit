import type { Position, Token } from "sql-ddl-kit-types";
export type { Position, Span, Token } from "sql-ddl-kit-types";
import { setting, lexicalSetting } from "./dialects/session.js";
import { resolveDialect, type Target, type Dialect } from "./dialects/index.js";

export class SqlSyntaxError extends SyntaxError {
  constructor(
    message: string,
    readonly position: Position,
  ) {
    super(`${message} at ${position.line}:${position.column}`);
    this.name = "SqlSyntaxError";
  }
}
export function scan(sql: string, dialect: Dialect) {
  const tokens: Token[] = [];
  dialect = { ...dialect };
  let first = 0,
    guardEnd = -1;
  let offset = 0,
    line = 1,
    column = 1;
  const pos = () => ({ offset, line, column });
  if (
    dialect.maxInputLength !== undefined &&
    sql.length > dialect.maxInputLength
  )
    throw new SqlSyntaxError("SQL input length limit exceeded", pos());
  const startWord = /[\p{L}_][\p{L}\p{M}\p{N}_$]*/uy;
  const number = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
  const dollar = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
  function match(re: RegExp) {
    re.lastIndex = offset;
    return re.exec(sql)?.[0];
  }
  function advance(n = 1) {
    while (n-- > 0) {
      const c = sql[offset++];
      if (c === "\n" || c === "\r") {
        if (c !== "\n" || sql[offset - 2] !== "\r") line++;
        column = 1;
      } else column++;
    }
  }
  while (offset < sql.length) {
    const start = pos(),
      c = sql[offset],
      at = (s: string) => sql.startsWith(s, offset);
    const fail = (s: string) => {
      throw new SqlSyntaxError(s, start);
    };
    if (offset === guardEnd) {
      advance(2);
      guardEnd = -1;
      continue;
    }
    if (/\s/.test(c)) {
      advance();
      continue;
    }
    if (
      (at("--") &&
        (dialect.dashCommentWithoutSpace ||
          /\s/.test(sql[offset + 2] ?? " "))) ||
      (dialect.hashComments && c === "#")
    ) {
      while (offset < sql.length && !/[\r\n]/.test(sql[offset])) advance();
      continue;
    }
    if (at("/*")) {
      if (dialect.executableComments && at("/*!")) {
        // SHOW CREATE emits these guards, active on all supported servers.
        const guard =
          match(/\/\*!(?:50100|50500)\s+(?=PARTITION\s+BY\b)/iy) ||
          match(/\/\*!80016\s+(?=NOT\s+ENFORCED\s*\*\/)/iy) ||
          match(/\/\*!50100\s+(?=WITH\s+PARSER\s+`[a-z0-9_]+`\s*\*\/)/iy) ||
          match(/\/\*!80003\s+(?=SRID\s+\d+\s*\*\/)/iy) ||
          match(/\/\*!(?:80000|80023)\s+(?=INVISIBLE\s*\*\/)/iy);
        const end = sql.indexOf("*/", offset + 3);
        if (
          !guard ||
          end < 0 ||
          guardEnd >= 0 ||
          !(
            tokens[first]?.text.toUpperCase() === "CREATE" ||
            (tokens[first]?.text.toUpperCase() === "ALTER" &&
              tokens[first + 1]?.text.toUpperCase() === "TABLE")
          ) ||
          sql.slice(offset, end).includes(";")
        )
          throw new SqlSyntaxError("Unsupported executable comment", start);
        guardEnd = end;
        advance(guard.length);
        continue;
      }
      advance(2);
      let depth = 1;
      while (depth && offset < sql.length) {
        if (at("*/")) {
          depth--;
          advance(2);
        } else if (dialect.nestedComments && at("/*")) {
          depth++;
          advance(2);
        } else advance();
      }
      if (depth) fail("Unclosed comment");
      continue;
    }
    if (tokens.length === dialect.maxTokens) fail("SQL token limit exceeded");
    let kind: Token["kind"] = "symbol";
    const tag = dialect.dollarStrings && match(dollar),
      escaped = dialect.escapeStrings && (at("E'") || at("e'"));
    if (tag) {
      const end = sql.indexOf(tag, offset + tag.length);
      if (end < 0) fail("Unclosed dollar string");
      advance(end + tag.length - offset);
      kind = "string";
    } else if (escaped || c === "'" || c === '"' || c === "`") {
      if (dialect.identifierQuote !== "`" && c === "`")
        fail("Unexpected backtick");
      if (escaped) advance();
      const quote = sql[offset];
      kind =
        quote === dialect.identifierQuote ||
        (quote === '"' && dialect.modes.has("ANSI_QUOTES"))
          ? "identifier"
          : "string";
      advance();
      let closed = false;
      while (offset < sql.length) {
        if (at(quote)) {
          advance();
          if (at(quote)) advance();
          else {
            closed = true;
            break;
          }
        } else if (
          kind === "string" &&
          ((dialect.backslashEscapes &&
            !dialect.modes.has("NO_BACKSLASH_ESCAPES")) ||
            !dialect.standardConformingStrings ||
            escaped) &&
          at("\\") &&
          offset + 1 < sql.length
        )
          advance(2);
        else advance();
      }
      if (!closed) fail("Unclosed quote");
    } else {
      const binary =
        dialect.columnAttributes && match(/(?:0x[0-9a-fA-F]+|0b[01]+)\b/y);
      const word = match(startWord),
        num = match(number);
      if (binary) {
        kind = "string";
        advance(binary.length);
      } else if (word) {
        kind = "word";
        advance(word.length);
      } else if (num) {
        kind = "number";
        advance(num.length);
      } else advance();
    }
    if (c === ";") {
      if (tokens[first]?.text.toUpperCase() === "SET") {
        const change = setting(
          tokens.slice(first).map((t) => t.text),
          dialect.postgresExtensions,
        );
        if (change) lexicalSetting(dialect, change);
      }
      first = tokens.length + 1;
    }
    tokens.push({
      kind,
      text: sql.slice(start.offset, offset),
      start,
      end: pos(),
    });
  }
  if (guardEnd >= 0)
    throw new SqlSyntaxError("Unclosed partition comment", pos());
  return { tokens, eof: pos() };
}
export function tokenize(sql: string, target: Target) {
  return scan(sql, resolveDialect(target)).tokens;
}
