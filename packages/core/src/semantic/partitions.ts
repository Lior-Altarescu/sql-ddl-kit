import type { Constraint, CreateTable, PartitionBound } from "../ast.js";
import type { Expression } from "../parser/expression.js";
import { children } from "../dependencies.js";
import type { Issue } from "./types.js";

// Only compare bounds whose ordering does not depend on casts or collation.
function numeric(items: Expression[]) {
  if (items.length !== 1) return;
  const item = items[0];
  if (item.kind === "Literal") {
    if (item.text === "MINVALUE") return -Infinity;
    if (item.text === "MAXVALUE") return Infinity;
    if (/^\d+$/.test(item.text) && Number.isSafeInteger(+item.text))
      return +item.text;
  }
  if (
    item.kind === "Unary" &&
    item.operator === "-" &&
    item.operand.kind === "Literal" &&
    Number.isSafeInteger(+item.operand.text)
  )
    return -Number(item.operand.text);
}
function overlap(a: PartitionBound, b: PartitionBound) {
  if (a.kind === "default" && b.kind === "default") return true;
  if (a.kind === "list" && b.kind === "list")
    return a.values.some(
      (x) =>
        x.kind === "Literal" &&
        b.values.some((y) => y.kind === "Literal" && y.text === x.text),
    );
  if (a.kind === "range" && b.kind === "range") {
    const l = numeric(a.from),
      h = numeric(a.to),
      x = numeric(b.from),
      y = numeric(b.to);
    return (
      l !== undefined &&
      h !== undefined &&
      x !== undefined &&
      y !== undefined &&
      l < y &&
      x < h
    );
  }
  if (a.kind === "hash" && b.kind === "hash") {
    const smaller = Math.min(a.modulus, b.modulus);
    return (
      Math.max(a.modulus, b.modulus) % smaller !== 0 ||
      a.remainder % smaller === b.remainder % smaller
    );
  }
  return false;
}
export function validatePartition(
  t: CreateTable,
  pg: boolean,
  tables: readonly CreateTable[],
  issue: Issue,
  uniqueIndexes: string[][] = [],
) {
  if (t.partitionOf) {
    const { parent, bound } = t.partitionOf;
    const same = (name: string[]) =>
      JSON.stringify(name) === JSON.stringify(parent);
    const table = tables.find((p) => same(p.name));
    const keys = table?.partitionBy;
    if (!table)
      issue(
        "UNKNOWN_PARTITION_PARENT",
        "Partition parent is absent from this schema",
        true,
      );
    else if (
      !keys ||
      (bound.kind === "default"
        ? keys.strategy === "hash"
        : keys.strategy !== bound.kind)
    )
      issue(
        "INVALID_PARTITION_BOUND",
        "Bound does not match parent partition strategy",
      );
    else if (bound.kind === "range") {
      if (
        [...bound.from, ...bound.to].some(
          (e) => e.kind === "Literal" && /^null$/i.test(e.text),
        )
      )
        issue("INVALID_PARTITION_BOUND", "NULL cannot bound a range");
      const l = numeric(bound.from),
        h = numeric(bound.to);
      if (
        bound.from.length !== keys.keys.length ||
        (l !== undefined && h !== undefined && l >= h)
      )
        issue(
          "INVALID_PARTITION_BOUND",
          "Range must match parent keys and be nonempty",
        );
    }
    for (const sibling of tables) {
      if (sibling === t) break;
      if (
        sibling.partitionOf &&
        same(sibling.partitionOf.parent) &&
        overlap(sibling.partitionOf.bound, bound)
      )
        issue(
          "PARTITION_OVERLAP",
          "Partition conflicts with " + sibling.name.join("."),
        );
    }
  }
  const by = t.partitionBy;
  if (!by) return;
  const normalize = (name: string) => (pg ? name : name.toLowerCase());
  const required = new Set<string>();
  let references = 0;
  function visit(e: Expression) {
    if (e.kind === "Reference") {
      references++;
      const key = normalize(e.name.at(-1)!);
      const column = t.columns.find((c) => normalize(c.name) === key);
      if (!column)
        issue("UNKNOWN_PARTITION_KEY", "Unknown partition key " + key);
      else if (pg && column.constraints.some((c) => c.kind === "Generated"))
        issue(
          "GENERATED_PARTITION_KEY",
          "Generated columns cannot be partition keys",
        );
      required.add(key);
    }
    for (const child of children(e)) visit(child);
  }
  for (const e of [...by.keys, ...(by.subpartition?.keys ?? [])]) {
    references = 0;
    visit(e);
    if (!references)
      issue("CONSTANT_PARTITION_KEY", "Partition keys must reference columns");
  }
  if (!pg)
    for (const clause of [by, by.subpartition]) {
      if (!clause || clause.columns || clause.strategy === "key") continue;
      const key = clause.keys[0];
      if (key.kind !== "Reference") continue;
      const column = t.columns.find(
        (c) => normalize(c.name) === normalize(key.name[0]),
      );
      if (
        column &&
        !/^(?:tinyint|smallint|mediumint|middleint|int(?:eger|[12348])?|bigint|bool(?:ean)?|year|bit|serial)$/i.test(
          column.dataType.name,
        )
      )
        issue(
          "PARTITION_KEY_TYPE",
          "MySQL expression partitioning requires an integer result",
        );
    }
  function simple(e: Expression): boolean {
    if (e.kind === "Group") return simple(e.items[0]);
    if (e.kind === "Collate") return simple(e.operand);
    return e.kind === "Reference";
  }
  const constraints = [
    ...t.constraints,
    ...t.columns.flatMap((c) => c.constraints),
  ];
  const unique = constraints.filter(
    (
      c,
    ): c is Extract<Constraint, { kind: "PrimaryKey" | "Unique" | "Index" }> =>
      c.kind === "PrimaryKey" ||
      c.kind === "Unique" ||
      (c.kind === "Index" && c.unique),
  );
  for (const columns of [...unique.map((c) => c.columns), ...uniqueIndexes]) {
    const covered = columns.map(normalize);
    if (
      (pg && by.keys.some((e) => !simple(e))) ||
      [...required].some((k) => !covered.includes(k))
    )
      issue(
        "PARTITION_UNIQUE_KEY",
        "Every unique key must include all partition columns",
      );
  }
  if (pg) return;
  if (t.temporary)
    issue(
      "TEMPORARY_PARTITION",
      "MySQL temporary tables cannot be partitioned",
    );
  if (constraints.some((c) => c.kind === "ForeignKey"))
    issue(
      "PARTITION_FOREIGN_KEY",
      "Partitioned InnoDB tables cannot use foreign keys",
    );
  if (
    (!by.keys.length || by.subpartition?.keys.length === 0) &&
    !unique.some(
      (c) =>
        c.kind === "PrimaryKey" ||
        (c.columns.length > 0 &&
          c.columns.every((name) =>
            t.columns
              .find((col) => normalize(col.name) === normalize(name))
              ?.constraints.some((k) => k.kind === "NotNull"),
          )),
    )
  )
    issue(
      "MISSING_PARTITION_KEY",
      "Empty KEY requires a primary or unique key",
    );
  const parts = by.partitions ?? [];
  const subcount =
    by.subpartition?.count ?? parts[0]?.subpartitions?.length ?? 1;
  if (
    (by.count && parts.length && parts.length !== by.count) ||
    (by.count ?? parts.length) * subcount > 8192
  )
    issue(
      "PARTITION_COUNT",
      "Partition count disagrees with definitions or exceeds 8192",
    );
  if (
    new Set(
      parts.map((p) => (p.options.ENGINE ?? t.options.ENGINE)?.toLowerCase()),
    ).size > 1
  )
    issue("PARTITION_ENGINE", "Partition engines must agree");
  const names = new Set<string>();
  let previous: number | undefined;
  const listed = new Set<string>();
  for (const part of parts) {
    for (const p of [part, ...(part.subpartitions ?? [])]) {
      const name = normalize(p.name);
      if (names.has(name))
        issue("DUPLICATE_PARTITION", "Duplicate partition " + p.name);
      names.add(name);
    }
    if (
      part.subpartitions?.length !== parts[0].subpartitions?.length ||
      (part.subpartitions && part.subpartitions.length !== subcount)
    )
      issue("PARTITION_COUNT", "Inconsistent subpartition count");
    if (part.bound?.kind === "lessThan") {
      const value = numeric(part.bound.values);
      if (value !== undefined && previous !== undefined && value <= previous)
        issue("INVALID_PARTITION_BOUND", "Partition boundaries must increase");
      previous = value;
    }
    if (part.bound?.kind === "list")
      for (const item of part.bound.values)
        if (item.kind === "Literal") {
          if (listed.has(item.text))
            issue("PARTITION_OVERLAP", "Duplicate list partition value");
          listed.add(item.text);
        }
  }
}
