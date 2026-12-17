import type { DataType } from "../ast.js";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
export function dataType(
  input: Stream,
  dialect: Dialect,
  allowCollation = true,
): DataType {
  const { here, peek, is, fail, span } = input;
  if (
    !peek() ||
    [
      "NOT",
      "NULL",
      "DEFAULT",
      "UNIQUE",
      "PRIMARY",
      "REFERENCES",
      "CHECK",
      "GENERATED",
    ].some(is)
  )
    fail("Expected data type");
  const start = here();
  return {
    kind: "DataType",
    ...dialect.readType(
      input,
      dialect.version,
      dialect.extensions,
      dialect.plugins,
      allowCollation,
      dialect.discovered,
      dialect.catalogTypes,
    ),
    ...span(start),
  };
}
export function parameters(s: Stream) {
  if (!s.eat("(")) return [];
  const args = s.list(() => s.raw(true));
  s.need(")");
  return args;
}
export function integer(s: Stream, value: string, min: number, max: number) {
  if (!/^[+-]?\d+$/.test(value) || Number(value) < min || Number(value) > max)
    s.fail("Expected integer from " + min + " to " + max);
  return Number(value);
}
