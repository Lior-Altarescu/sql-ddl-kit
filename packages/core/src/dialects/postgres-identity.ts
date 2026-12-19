import { stream, type Stream } from "../parser/stream.js";
import { resolveDialect, type Target } from "./index.js";
import { scan } from "../lexer.js";

// A sequence literal's separator or base prefix can span two lexer tokens.
function sequenceInteger(s: Stream) {
  const negative = s.eat("-");
  if (!negative) s.eat("+");
  const first = s.peek();
  if (first?.kind !== "number")
    return s.fail("Expected identity sequence integer");
  const next = s.peek(1);
  const joined =
    next?.kind === "word" && next.start.offset === first.end.offset;
  const literal = joined ? first.text + next.text : first.text;
  if (
    !/^(?:[0-9](?:_?[0-9])*|0x(?:_?[\da-f])+|0o(?:_?[0-7])+|0b(?:_?[01])+)$/i.test(
      literal,
    )
  )
    s.fail("Invalid identity sequence integer");
  // Even binary bigint needs at most 64 significant digits. Never convert an
  // arbitrary-length string to BigInt, but allow zero padding in every base.
  const prefix = /^0[xbo]/i.test(literal) ? literal.slice(0, 2) : "";
  const digits = literal
    .slice(prefix.length)
    .replaceAll("_", "")
    .replace(/^0+(?=.)/, "");
  if (digits.length > 64)
    s.fail("Identity sequence integer exceeds bigint range");
  const value = BigInt(prefix + digits) * (negative ? -1n : 1n);
  if (value !== BigInt.asIntN(64, value))
    s.fail("Identity sequence integer exceeds bigint range");
  s.take();
  if (joined) s.take();
  return value;
}

// Preserve the original options string for the public AST and SQL generation.
export function identityOptions(s: Stream) {
  s.need("(");
  const start = s.here();
  const seen = new Set<string>();
  do {
    identityOption(s, seen);
  } while (!s.is(")"));
  const options = s.source(start);
  s.need(")");
  return options;
}

export function identityOption(s: Stream, seen: Set<string>) {
  const start = s.here();
  const no = s.eat("NO");
  const option = s.peek()?.text.toUpperCase() ?? "";
  if (no && !["MINVALUE", "MAXVALUE", "CYCLE"].includes(option))
    s.fail("Expected MINVALUE, MAXVALUE or CYCLE after NO");
  const key = option === "UNLOGGED" ? "LOGGED" : option;
  if (seen.has(key)) s.fail("Duplicate identity option " + key);
  seen.add(key);
  if (no || key === "LOGGED" || key === "CYCLE") s.take();
  else if (s.eat("SEQUENCE")) {
    s.need("NAME");
    if (s.qualified().length > 3) s.fail("Invalid identity sequence name");
  } else if (s.eat("OWNED")) {
    s.need("BY");
    const owner = s.qualified();
    if (owner.length > 4 || (owner.length === 1 && owner[0] !== "none"))
      s.fail("Expected OWNED BY table.column or NONE");
  } else if (s.eat("RESTART")) {
    if (s.eat("WITH") || s.is("+") || s.is("-") || s.peek()?.kind === "number")
      sequenceInteger(s);
  } else if (s.eat("START")) {
    s.eat("WITH");
    sequenceInteger(s);
  } else if (s.eat("INCREMENT")) {
    s.eat("BY");
    if (sequenceInteger(s) === 0n) s.fail("Identity INCREMENT cannot be zero");
  } else if (s.eat("CACHE")) {
    if (sequenceInteger(s) <= 0n) s.fail("Identity CACHE must be positive");
  } else if (s.eat("MINVALUE") || s.eat("MAXVALUE")) sequenceInteger(s);
  else s.fail("Expected identity sequence option");
  return [key, s.source(start)] as const;
}

export function updateIdentityOptions(
  original: string,
  changes: Record<string, string>,
  target: Target,
) {
  const dialect = resolveDialect(target);
  const input = stream(
    original,
    scan(original, dialect),
    dialect.normalizeIdentifier,
  );
  const seen = new Set<string>();
  const options = new Map<string, string>();
  while (input.peek()) {
    const [key, sql] = identityOption(input, seen);
    options.set(key, sql);
  }
  for (const [key, sql] of Object.entries(changes)) options.set(key, sql);
  return [...options.values()].join(" ");
}
