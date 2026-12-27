import type {
  PartitionBound,
  PartitionBy,
  PartitionDefinition,
  PartitionKeys,
} from "../ast.js";
import type { Dialect } from "../dialects/index.js";
import { expression, type Expression } from "./expression.js";
import type { Stream } from "./stream.js";

export function partitionGrammar(s: Stream, d: Dialect) {
  const {
    need,
    eat,
    is,
    identifier,
    qualified,
    take,
    peek,
    list,
    fail,
    here,
    span,
  } = s;
  const pg = d.postgresExtensions;
  function number(min = 1, max = 2147483647) {
    const raw = peek()?.text ?? "";
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max)
      fail("Invalid partition number");
    take();
    return Number(raw);
  }
  function group<T>(read: () => T) {
    need("(");
    const values = list(read);
    need(")");
    return values;
  }
  function item() {
    const start = here();
    if (is("MAXVALUE") || (pg && is("MINVALUE"))) {
      const text = take().text.toUpperCase();
      return { kind: "Literal" as const, text, ...span(start) };
    }
    return expression(s, d);
  }
  function partitionOf(local: () => void) {
    need("PARTITION");
    need("OF");
    const parent = qualified();
    local();
    return { parent, bound: partitionBound() };
  }
  function partitionBound(): PartitionBound {
    let bound: PartitionBound;
    if (eat("DEFAULT")) bound = { kind: "default" };
    else {
      need("FOR");
      need("VALUES");
      if (eat("IN")) bound = { kind: "list", values: group(item) };
      else if (eat("FROM")) {
        const from = group(item);
        need("TO");
        const to = group(item);
        if (from.length !== to.length) fail("Mismatched partition bounds");
        bound = { kind: "range", from, to };
      } else {
        need("WITH");
        need("(");
        let modulus, remainder;
        for (let i = 0; i < 2; i++) {
          if (i) need(",");
          if (eat("MODULUS")) modulus = number();
          else {
            need("REMAINDER");
            remainder = number(0);
          }
        }
        need(")");
        if (
          modulus === undefined ||
          remainder === undefined ||
          remainder >= modulus
        )
          return fail("Invalid hash partition bound");
        bound = { kind: "hash", modulus, remainder };
      }
    }
    return bound;
  }
  function readKeys(sub = false): PartitionKeys {
    need("BY");
    const linear = !pg && eat("LINEAR");
    const strategy = eat("HASH")
      ? "hash"
      : !pg && eat("KEY")
        ? "key"
        : !linear && !sub && eat("RANGE")
          ? "range"
          : !linear && !sub && eat("LIST")
            ? "list"
            : fail("Expected partition strategy");
    const columns =
      !pg && (strategy === "range" || strategy === "list") && eat("COLUMNS");
    let algorithm;
    if (strategy === "key" && eat("ALGORITHM")) {
      need("=");
      algorithm = number(1, 2);
    }
    need("(");
    const operatorClasses: (string[] | null)[] = [];
    const keys =
      strategy === "key" && is(")")
        ? []
        : list(() => {
            const key = expression(s, d);
            if (pg) {
              const operand = key.kind === "Collate" ? key.operand : key;
              if (
                operand.kind === "Reference"
                  ? operand.name.length !== 1
                  : operand.kind !== "Group" && operand.kind !== "Call"
              )
                fail("Expected column or parenthesized partition expression");
              operatorClasses.push(is(",") || is(")") ? null : qualified());
            }
            return key;
          });
    need(")");
    if (
      (columns || strategy === "key") &&
      keys.some((e) => e.kind !== "Reference" || e.name.length !== 1)
    )
      fail("Expected partition column");
    if (
      (pg ? strategy === "list" : !columns && strategy !== "key") &&
      keys.length !== 1
    )
      fail("Expected one partition key");
    const result: PartitionKeys = { strategy, keys };
    if (operatorClasses.some(Boolean)) result.operatorClasses = operatorClasses;
    if (linear) result.linear = true;
    if (columns) result.columns = true;
    if (algorithm) result.algorithm = algorithm;
    if (!pg && eat(sub ? "SUBPARTITIONS" : "PARTITIONS"))
      result.count = number(1, 8192);
    return result;
  }
  function definition(
    by: Pick<PartitionBy, "strategy" | "keys" | "subpartition">,
    sub = false,
  ): PartitionDefinition {
    need(sub ? "SUBPARTITION" : "PARTITION");
    const part: PartitionDefinition = { name: identifier(), options: {} };
    if (!sub && (by.strategy === "range" || by.strategy === "list")) {
      need("VALUES");
      if (by.strategy === "range") {
        need("LESS");
        need("THAN");
        part.bound = {
          kind: "lessThan",
          values: is("MAXVALUE") ? [item()] : group(item),
        };
        if (part.bound.values.length !== by.keys.length)
          fail("Expected bound for each partition column");
      } else {
        need("IN");
        const values = group(item);
        if (
          by.keys.length > 1 &&
          values.some(
            (v) => v.kind !== "List" || v.items.length !== by.keys.length,
          )
        )
          fail("Expected tuple for each list value");
        part.bound = { kind: "list", values };
      }
    }
    while (
      is("STORAGE") ||
      is("ENGINE") ||
      is("COMMENT") ||
      is("TABLESPACE") ||
      is("MAX_ROWS") ||
      is("MIN_ROWS")
    ) {
      if (eat("STORAGE") && !is("ENGINE")) fail("Expected ENGINE");
      const option = take().text.toUpperCase();
      eat("=");
      if (option === "COMMENT" && peek()?.kind !== "string")
        fail("Expected partition comment");
      part.options[option] =
        option === "COMMENT"
          ? take().text
          : option.endsWith("_ROWS")
            ? String(number(0, Number.MAX_SAFE_INTEGER))
            : identifier();
    }
    if (!sub && by.subpartition && is("("))
      part.subpartitions = group(() => definition(by, true));
    return part;
  }
  function partitionBy() {
    if (!eat("PARTITION")) return;
    const by: PartitionBy = readKeys();
    if (!pg) {
      const explicit = by.strategy === "range" || by.strategy === "list";
      if (explicit && eat("SUBPARTITION")) by.subpartition = readKeys(true);
      if (explicit || is("(")) by.partitions = group(() => definition(by));
    }
    return by;
  }
  function listAdditions() {
    // The existing partition key comes from the table during replay.
    return group(() => definition({ strategy: "list", keys: [] }));
  }
  return { partitionOf, partitionBy, partitionBound, listAdditions };
}

export function partitionSQL(
  id: (name: string) => string,
  expr: (e: Expression) => string,
) {
  const values = (items: Expression[]) =>
    "(" + items.map(expr).join(", ") + ")";
  function bound(b: PartitionBound) {
    switch (b.kind) {
      case "default":
        return "DEFAULT";
      case "range":
        return "FOR VALUES FROM " + values(b.from) + " TO " + values(b.to);
      case "hash":
        return (
          "FOR VALUES WITH (MODULUS " +
          b.modulus +
          ", REMAINDER " +
          b.remainder +
          ")"
        );
      case "list":
        return "VALUES IN " + values(b.values);
      case "lessThan":
        return "VALUES LESS THAN " + values(b.values);
    }
  }
  function keys(k: PartitionKeys, sub = false) {
    const prefix = sub ? "SUBPARTITION" : "PARTITION";
    return (
      " " +
      prefix +
      " BY " +
      (k.linear ? "LINEAR " : "") +
      k.strategy.toUpperCase() +
      (k.algorithm ? " ALGORITHM=" + k.algorithm : "") +
      (k.columns ? " COLUMNS" : "") +
      " " +
      "(" +
      k.keys
        .map((key, i) => {
          const op = k.operatorClasses?.[i];
          return expr(key) + (op ? " " + op.map(id).join(".") : "");
        })
        .join(", ") +
      ")" +
      (k.count ? " " + prefix + "S " + k.count : "")
    );
  }
  function definitions(parts: PartitionDefinition[], sub = false): string {
    return (
      " (" +
      parts
        .map(
          (p) =>
            (sub ? "SUBPARTITION " : "PARTITION ") +
            id(p.name) +
            (p.bound ? " " + bound(p.bound) : "") +
            Object.entries(p.options)
              .map(([k, v]) => " " + k + "=" + (k === "TABLESPACE" ? id(v) : v))
              .join("") +
            (p.subpartitions ? definitions(p.subpartitions, true) : ""),
        )
        .join(", ") +
      ")"
    );
  }
  return {
    definitions,
    child: (b: PartitionBound) => (b.kind === "list" ? "FOR " : "") + bound(b),
    by: (k: PartitionBy) =>
      keys(k) +
      (k.subpartition ? keys(k.subpartition, true) : "") +
      (k.partitions ? definitions(k.partitions) : ""),
  };
}
