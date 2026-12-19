import type { Column, DataType, Target } from "sql-ddl-kit";

type Check = { kind: string; predicate: string };

const bits = new Map([
  ["tinyint", 8n],
  ["smallint", 16n],
  ["mediumint", 24n],
  ["int", 32n],
  ["bigint", 64n],
]);
function unsigned(type: DataType) {
  return type.modifiers.some((m) => m === "UNSIGNED" || m === "ZEROFILL");
}
function integerRange(type: DataType) {
  const width = bits.get(type.name);
  if (!width) return null;
  const size = 1n << width;
  return unsigned(type) ? [0n, size - 1n] : [-size / 2n, size / 2n - 1n];
}

// Build the literal exactly, also for PostgreSQL scales outside [0, precision].
function maximum(p: number, s: number) {
  if (s <= 0) return "9".repeat(p) + "0".repeat(-s);
  const digits = "9".repeat(p).padStart(s + 1, "0");
  return digits.slice(0, -s) + "." + digits.slice(-s);
}

function decimalChecks(
  a: DataType,
  b: DataType,
  col: string,
  mysql: boolean,
): Check[] | null {
  if (!b.arguments.length) return [];
  const [p, s] = b.arguments.map(Number);
  if (
    !Number.isInteger(p) ||
    p < 1 ||
    p > 1000 ||
    !Number.isInteger(s) ||
    Math.abs(s) > 1000
  )
    return null;
  const [oldP, oldS] = a.arguments.map(Number);
  const checks = [];
  const range =
    !a.arguments.length ||
    oldP - oldS > p - s ||
    (oldP - oldS === p - s && oldS > s);
  if (range) {
    const bound = maximum(p, s);
    const low = unsigned(b) ? "0" : "-" + bound;
    const predicate = `${col} < ${low} OR ${col} > ${bound}`;
    // PostgreSQL NUMERIC accepts NaN at every precision, unlike infinity.
    checks.push({
      kind: "decimal-range",
      predicate: mysql
        ? predicate
        : `${col} <> 'NaN'::numeric AND (${predicate})`,
    });
  } else if (!unsigned(a) && unsigned(b)) {
    checks.push({ kind: "decimal-range", predicate: `${col} < 0` });
  }
  if (!a.arguments.length || oldS > s) {
    const fn = mysql ? "TRUNCATE" : "TRUNC";
    checks.push({
      kind: "decimal-scale",
      predicate: `${fn}(${col}, ${s}) <> ${col}`,
    });
  }
  return checks;
}

// Types are the normalized column projections from planMigration.
// [] means no values need checking, null means the conversion needs review.
export function typeChecks(
  before: Column,
  after: Column,
  target: Target,
): Check[] | null {
  const a = before.dataType;
  const b = after.dataType;
  if (!a.builtIn || !b.builtIn || a.dimensions.length || b.dimensions.length)
    return null;
  const mysql = target.dialect === "mysql";
  const quote = mysql ? "`" : '"';
  const col = quote + before.name.replaceAll(quote, quote + quote) + quote;
  const from = integerRange(a),
    to = integerRange(b);
  if (from && to) {
    const terms = [];
    if (from[0] < to[0]) terms.push(`${col} < ${to[0]}`);
    if (from[1] > to[1]) terms.push(`${col} > ${to[1]}`);
    return terms.length
      ? [{ kind: "integer-range", predicate: terms.join(" OR ") }]
      : [];
  }
  if (a.name === b.name && ["decimal", "numeric"].includes(a.name))
    return decimalChecks(a, b, col, mysql);
  if (JSON.stringify(a.modifiers) !== JSON.stringify(b.modifiers)) return null;
  const text = /^(varchar|tinytext|text|mediumtext|longtext)$/;
  if (text.test(a.name) && !mysql && b.name === "text") return [];
  if (
    (text.test(a.name) && b.name === "varchar") ||
    (a.name === b.name && ["char", "varbinary"].includes(a.name))
  ) {
    const size = Number(b.arguments[0] ?? Infinity);
    // MySQL TEXT(M) selects a storage tier. M does not bound stored values.
    const sourceSize =
      a.name === "text" ? Infinity : Number(a.arguments[0] ?? Infinity);
    if (size >= sourceSize) return [];
    if (!Number.isSafeInteger(size) || size < 0) return null;
    const fn = b.name === "varbinary" ? "OCTET_LENGTH" : "CHAR_LENGTH";
    return [{ kind: "length", predicate: `${fn}(${col}) > ${size}` }];
  }
  return null;
}
