import {
  getCollations,
  type Column,
  type Constraint,
  type CreateIndex,
  type MysqlTarget,
} from "sql-ddl-kit";
import type { Change } from "../index.js";
import { listAppendOffset } from "../mysql-partitions.js";
import { losesNumericRange } from "../safety.js";
import type { RiskContext, Profile, Conditional } from "./types.js";

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const conditional = "conditional";
function cost(
  level: Profile["level"],
  reason: string,
  algorithm: Profile["algorithm"],
  lock: Profile["lock"],
  tableRebuild: Conditional,
  tableScan: Conditional,
  mayLoseData = false,
): Profile {
  return {
    level,
    reasons: [reason],
    algorithm,
    lock,
    tableRebuild,
    tableScan,
    mayLoseData,
    concurrentReads: true,
    concurrentWrites: lock === "DEFAULT" ? conditional : lock !== "SHARED",
  };
}
const copy = (reason: string, mayLoseData = false) =>
  cost(
    mayLoseData ? "critical" : "high",
    reason + " A table copy blocks writes and needs temporary storage.",
    "COPY",
    "SHARED",
    true,
    true,
    mayLoseData,
  );
const rebuild = (reason: string) =>
  cost(
    "high",
    reason + " In-place reorganization reads and rebuilds the table.",
    "INPLACE",
    "DEFAULT",
    true,
    true,
  );

function varcharBytes(col: Column, target: MysqlTarget, ctx: RiskContext) {
  const charset = col.dataType.modifiers
    .find((m) => m.startsWith("CHARSET "))
    ?.slice(8);
  const collation = col.dataType.modifiers
    .find((m) => m.startsWith("COLLATE "))
    ?.slice(8);
  const opts = ctx.table?.options;
  const name = (
    charset ||
    collation ||
    opts?.CHARSET ||
    opts?.COLLATE ||
    target.characterSet ||
    target.collation
  )?.toLowerCase();
  return getCollations(target).find(
    (c) => c.charset === name || c.name === name,
  )?.maxBytes;
}
function alter(
  a: Column,
  b: Column,
  target: MysqlTarget,
  ctx: RiskContext,
): Profile {
  const profile = columnChange(a, b, target, ctx);
  const required = (column: Column) =>
    column.constraints.some((c) => c.kind === "NotNull");
  if (required(a) || !required(b) || strictMode(target)) return profile;
  if (target.sqlMode !== undefined)
    return copy(
      "Without strict mode MySQL can replace existing NULLs with implicit defaults.",
      true,
    );
  return cost(
    "critical",
    "Strict mode rejects existing NULLs. Without strict mode MySQL copies the table and can replace NULLs with implicit defaults.",
    profile.algorithm === "COPY" ? "COPY" : "DEFAULT",
    profile.lock,
    true,
    true,
    true,
  );
}
function columnChange(
  a: Column,
  b: Column,
  target: MysqlTarget,
  ctx: RiskContext,
): Profile {
  const prev = a.dataType,
    next = b.dataType;
  const structural = (col: Column) =>
    col.constraints.filter((c) => c.kind !== "Default");
  const oldGeneration = a.constraints.find((c) => c.kind === "Generated");
  const generation = b.constraints.find((c) => c.kind === "Generated");
  if (!oldGeneration && generation?.storage === "stored")
    return copy(
      "Recomputing the column replaces existing values with generated values.",
      true,
    );
  if (same(prev, next)) {
    if (oldGeneration?.storage === "stored" && !generation)
      return copy("Existing generated values become ordinary stored values.");
    if (
      oldGeneration &&
      generation &&
      !same(oldGeneration.tree, generation.tree)
    )
      return copy(
        "The generated expression changes. Existing rows can produce different values.",
      );
    if (same(structural(a), structural(b)))
      return cost(
        "low",
        "Only the default or column metadata changes.",
        "INSTANT",
        "METADATA",
        false,
        false,
      );
    return rebuild(
      "Column constraints or generation changed. Check existing values.",
    );
  }
  const from = prev.name.toLowerCase(),
    to = next.name.toLowerCase();
  if (
    (from === "varchar" || from === "varbinary") &&
    to === from &&
    same(prev.modifiers, next.modifiers)
  ) {
    const type = from.toUpperCase();
    const oldWidth = Number(prev.arguments[0]),
      newWidth = Number(next.arguments[0]);
    if (newWidth > oldWidth && same(structural(a), structural(b))) {
      const bytes = from === "varbinary" ? 1 : varcharBytes(a, target, ctx);
      if (!bytes)
        return cost(
          "high",
          "The effective character set determines whether VARCHAR crosses the 255-byte length-prefix boundary.",
          "DEFAULT",
          "DEFAULT",
          conditional,
          conditional,
        );
      if (oldWidth * bytes <= 255 && newWidth * bytes > 255)
        return copy(type + " crosses the 255-byte length-prefix boundary.");
      return cost(
        "low",
        type + " widening preserves the length-prefix width.",
        "INPLACE",
        "NONE",
        false,
        false,
      );
    }
    if (newWidth < oldWidth)
      return narrowing(
        type + " narrows from " + oldWidth + " to " + newWidth + ".",
        target,
      );
  }
  if (losesNumericRange(prev, next)) {
    if (
      /^(decimal|numeric)$/.test(from) &&
      Number(next.arguments[1]) < Number(prev.arguments[1])
    )
      return copy(
        "Reduced decimal scale may round values even in strict mode.",
        true,
      );
    return narrowing(
      "The target numeric range excludes some source values.",
      target,
    );
  }
  if (
    [from, to].every((t) => /^(tinyint|smallint|mediumint|int|bigint)$/.test(t))
  )
    return copy("The integer storage type changes.");
  return copy("Review conversion and possible changes to stored values.", true);
}
function strictMode(target: MysqlTarget) {
  return String(target.sqlMode)
    .split(",")
    .some((m) =>
      /^(strict_trans_tables|strict_all_tables|traditional)$/i.test(m.trim()),
    );
}
function narrowing(reason: string, target: MysqlTarget) {
  if (strictMode(target))
    return copy(reason + " Strict mode rejects incompatible values.");
  return copy(
    reason +
      (target.sqlMode === undefined
        ? " SQL mode was omitted. Strict mode rejects incompatible values. Non-strict mode can truncate or clip them."
        : " Without strict mode values can be truncated or clipped."),
    true,
  );
}
export function mysqlRisk(
  change: Change,
  target: MysqlTarget,
  ctx: RiskContext,
): Profile {
  const { object, kind } = change;
  const engine = ctx.table?.options.ENGINE;
  const nonInno = engine && !/^innodb$/i.test(engine);
  if (
    object === "option" &&
    change.name?.[0] === "CHARSET" &&
    /^utf8mb4$/i.test(String(change.before)) &&
    /^utf8mb3$/i.test(String(change.after))
  )
    return copy(
      "Manual review required. utf8mb3 cannot represent four-byte Unicode characters. Check for data loss before conversion.",
      true,
    );
  if (nonInno) {
    // A different storage engine invalidates online DDL predictions. It does
    // not make an unsafe conversion or repartitioning safe.
    const conversion =
      object === "column" && kind === "alter"
        ? alter(change.before as Column, change.after as Column, target, ctx)
        : undefined;
    const loss = conversion?.mayLoseData === true || object === "partition";
    return {
      ...cost(
        loss ? "critical" : "high",
        loss
          ? "Stored values may be lost or changed. Verify the storage engine's DDL behavior."
          : "Storage engine requires engine-specific verification.",
        "DEFAULT",
        "DEFAULT",
        conditional,
        conditional,
      ),
      mayLoseData: loss,
      concurrentReads: conditional,
    };
  }
  if (object === "index") {
    if (ctx.table?.temporary)
      return copy("Temporary tables support only COPY.");
    const idx = (change.after ?? change.before) as CreateIndex;
    if (
      kind === "alter" &&
      same(
        { ...(change.before as object), invisible: undefined },
        { ...(change.after as object), invisible: undefined },
      )
    )
      return cost(
        "medium",
        "Changing index visibility can change query plans.",
        "INPLACE",
        "METADATA",
        false,
        false,
      );
    if (kind === "drop")
      return cost(
        "medium",
        "Removing the index can change query plans.",
        "INPLACE",
        "METADATA",
        false,
        false,
      );
    if (idx.fulltext || idx.spatial)
      return cost(
        "high",
        "Specialized index builds block writes. The first FULLTEXT index may rebuild storage.",
        "INPLACE",
        "SHARED",
        idx.fulltext ? conditional : false,
        true,
      );
    return cost(
      "medium",
      "Index construction scans rows and consumes disk space.",
      "INPLACE",
      "NONE",
      false,
      true,
    );
  }
  if (object === "constraint") {
    const c = (change.after ?? change.before) as Constraint;
    if (c.kind === "PrimaryKey")
      return kind === "drop"
        ? copy("Removing the clustered key reorganizes storage.")
        : rebuild("Adding a clustered key requires validating existing rows.");
    if (c.kind === "Unique")
      return cost(
        "medium",
        "Check dependent keys and uniqueness.",
        "INPLACE",
        "DEFAULT",
        false,
        kind !== "drop",
      );
    return cost(
      "high",
      "Constraint validation and locks depend on enforcement and referenced tables.",
      "DEFAULT",
      "DEFAULT",
      conditional,
      conditional,
    );
  }
  if (object === "columnOrder") return rebuild("Stored column order changes.");
  if (engine && listAppendOffset(change))
    return cost(
      "medium",
      "Adding LIST partitions leaves existing rows in their partitions. Metadata locks can still wait.",
      "INPLACE",
      "METADATA",
      false,
      false,
    );
  if (engine && object === "partition")
    return copy(
      "Replacing the partition layout redistributes existing rows.",
      true,
    );
  if (engine && object === "option" && !ctx.table!.temporary) {
    if (change.name![0] === "COMMENT")
      return cost(
        "low",
        "Changing the table comment updates metadata. Metadata locks can still wait.",
        "INPLACE",
        "METADATA",
        false,
        false,
      );
    if (
      change.name![0] === "ROW_FORMAT" &&
      !ctx.indexes?.some((i) => i.fulltext || i.spatial)
    )
      return rebuild(
        "Changing the InnoDB row format rewrites the stored rows.",
      );
  }
  if (object === "partition")
    return cost(
      "critical",
      "Repartitioning can move or discard rows.",
      "DEFAULT",
      "DEFAULT",
      conditional,
      conditional,
    );
  if (object === "option")
    return cost(
      "high",
      "Table settings can change storage or encoding.",
      "DEFAULT",
      "DEFAULT",
      conditional,
      conditional,
    );
  const col = (change.after ?? change.before) as Column;
  if (kind === "alter") return alter(change.before as Column, col, target, ctx);
  const check = col.constraints.some((c) =>
    c.kind === "Default"
      ? c.tree?.kind !== "Literal"
      : c.kind !== "Null" && c.kind !== "NotNull",
  );
  const generated = col.constraints.find((c) => c.kind === "Generated");
  const compressed =
    ctx.table?.options.ROW_FORMAT?.toLowerCase() === "compressed";
  const restricted = compressed || ctx.indexes?.some((i) => i.fulltext);
  const stored = kind === "add" && generated?.storage === "stored";
  const indexed =
    kind === "add" &&
    col.constraints.some((c) =>
      ["AutoIncrement", "Unique", "PrimaryKey", "ForeignKey"].includes(c.kind),
    );
  if (ctx.table?.temporary) return copy("Temporary tables support only COPY.");
  if (stored) return copy("Stored generated values must be computed.");
  if (indexed)
    return cost(
      "high",
      "Adding a key or auto-increment value may reorganize the table and restrict writes.",
      "DEFAULT",
      "DEFAULT",
      conditional,
      true,
    );
  if (generated && generated.storage !== "stored") {
    if (engine && !ctx.table?.partitionBy && !restricted)
      return cost(
        "low",
        "A virtual column on a nonpartitioned InnoDB table normally changes metadata only. Metadata locks can still wait.",
        "INSTANT",
        "METADATA",
        false,
        false,
      );
    return cost(
      "medium",
      "Generated-column storage and partitioning affect rebuild requirements.",
      "DEFAULT",
      "DEFAULT",
      conditional,
      conditional,
    );
  }
  if (check && kind === "add" && !restricted)
    return cost(
      "high",
      "Constraints or computed defaults can require validation or a rebuild to populate existing rows.",
      "DEFAULT",
      "DEFAULT",
      conditional,
      conditional,
    );
  if (restricted) return rebuild("Plan for a non-instant column change.");
  if (engine) {
    const required =
      kind === "add" && col.constraints.some((c) => c.kind === "NotNull");
    // MySQL raised this limit in 9.1. Table history is not in CREATE TABLE.
    const limit = target.version === "8.4" ? 64 : 255;
    return cost(
      required ? "medium" : "low",
      `InnoDB normally uses INSTANT. Physical row limits or reaching ${limit} row versions can require a rebuild. Metadata locks can still wait.` +
        (required
          ? " Check the default assigned to existing rows for the new NOT NULL column."
          : ""),
      "INSTANT",
      "METADATA",
      false,
      false,
    );
  }
  return cost(
    "high",
    "Eligible InnoDB columns can change instantly. DEFAULT may fall back to a rebuild.",
    "DEFAULT",
    "DEFAULT",
    conditional,
    conditional,
  );
}
