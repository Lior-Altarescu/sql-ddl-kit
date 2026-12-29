import type { Expression } from "../parser/expression.js";
import type { TypedExpression } from "./validate.js";
export interface Size {
  length?: number;
  precision?: number;
  scale?: number;
}
const integerDigits = new Map(
  Object.entries({
    tinyint: 3,
    smallint: 5,
    mediumint: 7,
    int: 10,
    integer: 10,
    bigint: 19,
  }),
);
export function declaredSize(
  type: string | undefined,
  args: string[],
  pg: boolean,
): Size {
  if (!type) return {};
  if (integerDigits.has(type))
    return { precision: integerDigits.get(type), scale: 0 };
  if (/^(numeric|decimal)$/.test(type) && (args.length || !pg))
    return { precision: Number(args[0] ?? 10), scale: Number(args[1] ?? 0) };
  if (/^(character( varying)?|(var)?(char|binary))$/.test(type) && args.length)
    return { length: Number(args[0]) };
  return {};
}
export function modifiers(type?: string) {
  return (
    type?.match(/\(\s*(\d+(?:\s*,\s*[+-]?\d+)?)\s*\)/)?.[1].split(",") ?? []
  );
}
function numberArg(e?: Expression) {
  if (!e) return;
  if (e.kind === "Literal" && /^\d+$/.test(e.text)) return Number(e.text);
  if (e.kind === "Unary" && e.operator === "-" && e.operand.kind === "Literal")
    return -Number(e.operand.text);
}
export function expressionSize(
  e: Expression,
  type: string | undefined,
  inputs: TypedExpression[],
  pg: boolean,
  increment = 4,
): Size {
  const [a, b] = inputs;
  const copy = (n?: Size): Size =>
    (n && { length: n.length, precision: n.precision, scale: n.scale }) || {};
  if (
    e.kind === "Collate" ||
    e.kind === "Group" ||
    (e.kind === "Unary" && e.operator !== "NOT")
  )
    return copy(a);
  if (e.kind === "Cast") return declaredSize(type, e.dataType.arguments, pg);
  if (e.kind === "Literal") {
    if (/^(?:\d+|\d*\.\d+)$/.test(e.text))
      return {
        precision: e.text.replace(".", "").length,
        scale: e.text.split(".")[1]?.length ?? 0,
      };
    if (e.text.startsWith("'") && !e.text.includes("\\"))
      return {
        length: Array.from(e.text.slice(1, -1).replaceAll("''", "'")).length,
      };
  }
  if (e.kind === "Call" && e.sqlJson) {
    if (e.sqlJson.returning)
      return declaredSize(type, e.sqlJson.returning.arguments, pg);
    return pg ? {} : { length: 512 };
  }
  if (pg && e.kind === "Call") {
    const name = e.name.at(-1)!.toLowerCase();
    if (name === "md5") return { length: 32 };
    if (
      name === "encode" &&
      a?.length !== undefined &&
      b?.text?.toLowerCase() === "'hex'"
    )
      return { length: a.length * 2 };
    const algorithm =
      name === "digest"
        ? b?.text?.slice(1, -1).toLowerCase()
        : name === "hmac"
          ? inputs[2]?.text?.slice(1, -1).toLowerCase()
          : name;
    if (type === "bytea" && algorithm) {
      const bits = /^sha-?(224|256|384|512)$/.exec(algorithm);
      if (bits) return { length: Number(bits[1]) / 8 };
      if (algorithm === "md5") return { length: 16 };
      if (algorithm === "sha1") return { length: 20 };
    }
  }
  if (pg) return {};
  if (
    e.kind === "Binary" &&
    type === "decimal" &&
    a.precision !== undefined &&
    b.precision !== undefined
  ) {
    const x = a.scale ?? 0,
      y = b.scale ?? 0;
    let precision =
        Math.max(a.precision - x, b.precision - y) + Math.max(x, y) + 1,
      scale = Math.max(x, y);
    if (e.operator === "*") {
      precision = a.precision + b.precision;
      scale = x + y;
    }
    if (e.operator === "/") {
      precision = a.precision + y + increment;
      scale = x + increment;
    }
    if (e.operator === "%" || e.operator === "MOD")
      precision = Math.max(a.precision, b.precision);
    return { precision: Math.min(65, precision), scale: Math.min(30, scale) };
  }
  if (e.kind === "Call") {
    const name = e.name.at(-1)!.toLowerCase();
    if (name === "sha2") {
      const bits = numberArg(e.args[1]);
      if (bits !== undefined && [0, 224, 256, 384, 512].includes(bits))
        return { length: (bits || 256) / 4 };
    }
    if (
      [
        "lower",
        "upper",
        "lcase",
        "ucase",
        "reverse",
        "trim",
        "abs",
        "nullif",
        "json_unquote",
      ].includes(name)
    )
      return copy(e.trimDirection ? inputs.at(-1) : a);
    if (["substr", "substring"].includes(name) && a?.length !== undefined) {
      const len = numberArg(e.args[2]);
      return {
        length:
          len === undefined ? a.length : Math.min(a.length, Math.max(0, len)),
      };
    }
    if (name === "concat" && inputs.every((n) => n.length !== undefined))
      return { length: inputs.reduce((sum, n) => sum + n.length!, 0) };
    if (
      name === "round" &&
      a?.precision !== undefined &&
      a.scale !== undefined
    ) {
      const decimals = b ? numberArg(e.args[1]) : 0;
      if (decimals !== undefined) {
        const scale = Math.max(0, Math.min(decimals, a.scale));
        return {
          precision: a.precision - a.scale + scale + Number(scale < a.scale),
          scale,
        };
      }
    }
    if (
      ["floor", "ceil", "ceiling"].includes(name) &&
      a?.precision !== undefined
    )
      return {
        precision: a.precision - (a.scale ?? 0) + Number(!!a.scale),
        scale: 0,
      };
  }
  if (
    e.kind === "Case" ||
    (e.kind === "Call" &&
      ["coalesce", "ifnull", "greatest", "least", "if"].includes(
        e.name.at(-1)!.toLowerCase(),
      ))
  ) {
    const values =
      e.kind === "Case"
        ? [
            ...e.branches.map((_, i) => inputs[(e.subject ? 2 : 1) + 2 * i]),
            ...(e.otherwise ? [inputs.at(-1)!] : []),
          ]
        : e.name.at(-1)!.toLowerCase() === "if"
          ? inputs.slice(1)
          : inputs;
    if (values.length && values.every((v) => v.precision !== undefined)) {
      const scale = Math.max(...values.map((v) => v.scale ?? 0));
      return {
        precision:
          Math.max(...values.map((v) => v.precision! - (v.scale ?? 0))) + scale,
        scale,
      };
    }
    if (values.length && values.every((v) => v.length !== undefined))
      return { length: Math.max(...values.map((v) => v.length!)) };
  }
  return {};
}
export function assignmentRisks(
  source: TypedExpression,
  destination: string,
  size: Size,
) {
  const risks: string[] = [];
  if (
    size.length !== undefined &&
    (source.length === undefined || source.length > size.length)
  )
    risks.push("truncation");
  if (size.precision !== undefined && source.precision !== undefined) {
    if ((source.scale ?? 0) > (size.scale ?? 0)) risks.push("rounding");
    if (
      source.precision - (source.scale ?? 0) >
      size.precision - (size.scale ?? 0)
    )
      risks.push("overflow");
  }
  if (
    size.precision !== undefined &&
    source.precision === undefined &&
    /^(double|double precision|real|float|numeric|decimal)$/.test(
      source.type ?? "",
    )
  )
    risks.push("rounding", "overflow");
  if (
    integerDigits.has(destination) &&
    source.precision === undefined &&
    integerDigits.has(source.type ?? "") &&
    integerDigits.get(source.type!)! > integerDigits.get(destination)!
  )
    risks.push("overflow");
  return risks;
}
