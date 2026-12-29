import { geographic } from "../dialects/postgis-3.7.js";
import { resolveDomain } from "./domains.js";
import type { Target } from "../dialects/index.js";
import {
  defaultCollations,
  mysqlCollations,
  pgSettings,
  sqlModes,
} from "../dialects/settings.js";
import type { DataType } from "../ast.js";
import type { Expression } from "../parser/expression.js";
import type { Issue } from "./types.js";
import { normalize } from "./types.js";
import type { TypedExpression } from "./validate.js";
export interface Attributes {
  domain?: import("../dialects/settings.js").Domain;
  charset?: string;
  collation?: string;
  coercibility?: number;
  unsigned?: boolean;
  zerofill?: boolean;
}
export interface ColumnInfo extends Attributes {
  table: string[];
  name: string;
  type: string;
  extension?: string;
}
const unquote = (s: string) => s.replace(/^[`"']|[`"']$/g, "");
const charsetName = (s: string) =>
  unquote(s)
    .toLowerCase()
    .replace(/^utf8$/, "utf8mb3");
const collationName = (s: string) =>
  unquote(s)
    .toLowerCase()
    .replace(/^utf8_/, "utf8mb3_");
const numeric =
  /^(tinyint|smallint|mediumint|int|integer|bigint|decimal|float|double|real)$/;
const textual =
  /^(char|varchar|character( varying)?|text|name|citext|tinytext|mediumtext|longtext|enum|set|nchar|nvarchar|national char(acter)?( varying)?)$/;
const widths = new Map(
  Object.entries({
    tinyint: 8,
    smallint: 16,
    mediumint: 24,
    int: 32,
    bigint: 64,
  }),
);
function mysqlText(
  charset: string | undefined,
  collation: string | undefined,
  parent: Attributes,
  issue: Issue,
): Attributes {
  const coll = collation ? collationName(collation) : undefined;
  const info = coll ? mysqlCollations.get(coll) : undefined;
  const cs = charset
    ? charsetName(charset)
    : (info?.charset ?? parent.charset ?? "utf8mb4");
  if (!defaultCollations.has(cs))
    issue("UNKNOWN_CHARACTER_SET", "Unknown character set " + cs);
  if (coll && !info) issue("UNKNOWN_COLLATION", "Unknown collation " + coll);
  if (info && info.charset !== cs)
    issue("COLLATION_CHARSET_MISMATCH", coll + " does not belong to " + cs);
  return {
    charset: cs,
    collation:
      coll ??
      (!charset ? parent.collation : undefined) ??
      defaultCollations.get(cs),
  };
}
export function attributes(target: Target, version: string) {
  const pg = target.dialect === "postgresql";
  const modes = pg ? new Set<string>() : sqlModes(target.sqlMode);
  const strict =
    modes.has("STRICT_TRANS_TABLES") || modes.has("STRICT_ALL_TABLES");
  const catalog = pg
    ? pgSettings(
        version,
        target.plugins,
        !!target.catalogCollations,
        target.catalogTypes,
      )
    : undefined;
  const encoding = pg
    ? (target.encoding ?? "UTF8").toUpperCase().replace("UTF-8", "UTF8")
    : "";
  const dbColl = pg ? (target.collation ?? "default") : "";
  const invalid = (code: string, message: string) => {
    throw new RangeError(code + ": " + message);
  };
  const db = pg
    ? { charset: encoding, collation: dbColl }
    : mysqlText(target.characterSet, target.collation, {}, invalid);
  const connection = pg
    ? db
    : mysqlText(
        target.connectionCharacterSet,
        target.connectionCollation,
        {},
        invalid,
      );
  const normal = (s: string) => {
    let name = s
      .trim()
      .replace(
        /\s(?:unsigned|signed|zerofill|charset|character set|collate)\b[\s\S]*/i,
        "",
      );
    name = name.trimEnd();
    if (pg) {
      const parts = (
        name.split("(", 1)[0].match(/"(?:[^"]|"")*"|[^.]+/g) ?? []
      ).map((x) =>
        x.startsWith('"') ? unquote(x).replaceAll('""', '"') : x.toLowerCase(),
      );
      const key = parts.join(".");
      if (catalog!.types.has(key)) return key;
      if (
        parts.length === 2 &&
        ((catalog!.types.has(parts[1]) &&
          (catalog!.types.get(parts[1])?.schema ?? "public") === parts[0]) ||
          parts[0] === "pg_catalog")
      )
        name = parts[1];
    }
    if (modes.has("REAL_AS_FLOAT") && name.toLowerCase() === "real")
      return "float";
    return normalize(name, pg);
  };
  function pgCollation(name: string | string[], issue: Issue) {
    // The expression parser already folds unquoted names and removes quotes.
    const parts =
      typeof name === "string"
        ? (name.match(/"(?:[^"]|"")*"|[^.]+/g) ?? []).map((s) =>
            s.startsWith('"')
              ? unquote(s).replaceAll('""', '"')
              : s.toLowerCase(),
          )
        : name;
    const key = (
      parts[0] === "pg_catalog" && parts.length === 2 ? parts.slice(1) : parts
    ).join(".");
    if (pg && target.collations?.includes(key)) return key;
    const required =
      pg && target.catalogCollations
        ? target.catalogCollations.find(
            (c) =>
              (c.visible && c.name === key) || c.schema + "." + c.name === key,
          )?.encoding
        : catalog!.collations.get(key);
    if (required === undefined)
      issue(
        "UNKNOWN_COLLATION",
        "Collation " + key + " is absent from the PostgreSQL snapshot",
        true,
      );
    else if (required && required !== encoding)
      issue("COLLATION_ENCODING_MISMATCH", key + " needs " + required);
    return key;
  }
  function table(options: Record<string, string>, issue: Issue) {
    return pg ? db : mysqlText(options.CHARSET, options.COLLATE, db, issue);
  }
  function typeName(dt: DataType | string) {
    if (typeof dt === "string") return normal(dt);
    if (
      pg &&
      dt.extension &&
      dt.name.includes(".") &&
      !catalog!.types.has(dt.name)
    )
      return normal(dt.name.split(".").at(-1)!);
    const zoned =
      pg &&
      /^(time|timestamp)$/i.test(dt.name) &&
      dt.modifiers.some((m) => /^with\s+time\s+zone$/i.test(m));
    return normal(zoned ? dt.name + " with time zone" : dt.name);
  }
  function column(dt: DataType | string, parent: Attributes, issue: Issue) {
    const mods = typeof dt === "string" ? dt : dt.modifiers.join(" ");
    let type = typeName(dt);
    if (pg && /\b(unsigned|zerofill|character set|charset)\b/i.test(mods))
      issue(
        "INVALID_TYPE_MODIFIER",
        "PostgreSQL has no per-column character set or unsigned modifier",
      );
    if (
      !pg &&
      ((mods.match(/\bcollate\s+/gi)?.length ?? 0) > 1 ||
        (mods.match(/\b(?:charset|character\s+set)\s+/gi)?.length ?? 0) > 1)
    )
      issue(
        "DUPLICATE_CHARACTER_ATTRIBUTE",
        "Duplicate character set or collation",
      );
    const coll = /\bcollate\s+("(?:[^"]|"")*"(?:\."[^"]*")?|[^\s]+)/i.exec(
      mods,
    )?.[1];
    const info: Attributes = {};
    if (pg) {
      const spec =
        catalog!.types.get(type) ??
        (target.catalogCollations
          ? pgSettings(version).types.get(type)
          : undefined);
      if (
        typeof dt !== "string" &&
        dt.extension === "postgis" &&
        spec?.name === "geography" &&
        dt.arguments[1]
      ) {
        const srid = Number(dt.arguments[1]);
        const known = target.plugins
          ?.find((p) => p.extension === "postgis")
          ?.version?.startsWith("3.7")
          ? geographic.get(srid)
          : undefined;
        if (
          known === false ||
          srid === 3857 ||
          (srid >= 32601 && srid <= 32660) ||
          (srid >= 32701 && srid <= 32760)
        )
          issue(
            "PROJECTED_GEOGRAPHY",
            "PostGIS geography requires longitude/latitude coordinates",
          );
        else if (
          known === undefined &&
          srid > 0 &&
          ![4326, 4269, 4979].includes(srid)
        )
          issue(
            "UNKNOWN_GEOGRAPHY_SRID",
            "Check SRID " + srid + " against spatial_ref_sys",
            true,
          );
      }
      const domain = resolveDomain(type, catalog!.types);
      if (domain && (typeof dt === "string" || !dt.dimensions.length))
        info.domain = domain;
      if (domain && typeof dt !== "string" && dt.arguments.length)
        issue("DOMAIN_MODIFIER", "A domain cannot take modifiers");
      if (
        spec?.hasModifiers &&
        !spec.modifiers &&
        typeof dt !== "string" &&
        dt.arguments.length
      )
        issue(
          "UNKNOWN_TYPE_MODIFIER",
          "Modifier needs server validation",
          true,
        );
      const collatable = textual.test(domain?.base ?? type) || spec?.collatable;
      if (coll && !collatable)
        issue("NONCOLLATABLE_TYPE", "Cannot apply COLLATE to " + type);
      if (collatable)
        Object.assign(info, {
          charset: encoding,
          collation: coll ? pgCollation(coll, issue) : dbColl,
          coercibility: 2,
        });
      if (
        typeof dt !== "string" &&
        spec?.extension &&
        !dt.extension &&
        !dt.builtIn
      )
        issue(
          "UNRESOLVED_EXTENSION_TYPE",
          type + " normally belongs to " + spec.extension,
          true,
        );
      if (typeof dt !== "string" && dt.dimensions.length) type += "[]";
    } else if (numeric.test(type) || type === "serial") {
      info.unsigned =
        type === "serial" || /\b(unsigned|zerofill)\b/i.test(mods);
      if (/\bzerofill\b/i.test(mods)) info.zerofill = true;
      if (type === "serial") type = "bigint";
    } else if (textual.test(type)) {
      const cs =
        /\b(?:charset|character\s+set)\s+(\S+)/i.exec(mods)?.[1] ??
        (/^n(char|varchar|ational)/i.test(type)
          ? "utf8mb3"
          : /\bascii\b/i.test(mods)
            ? "latin1"
            : /\bunicode\b/i.test(mods)
              ? "ucs2"
              : /\bbyte\b/i.test(mods)
                ? "binary"
                : undefined);
      const chars = mysqlText(cs, coll, parent, issue);
      if (chars.charset === "binary")
        type =
          type === "char"
            ? "binary"
            : type === "varchar"
              ? "varbinary"
              : type.replace("text", "blob");
      else {
        if (!coll && /\bbinary\b/i.test(mods))
          chars.collation = chars.charset + "_bin";
        Object.assign(info, chars, { coercibility: 2 });
        const max = mysqlCollations.get(chars.collation ?? "")?.maxBytes;
        if (
          type === "varchar" &&
          max &&
          typeof dt !== "string" &&
          Number(dt.arguments[0]) * max > 65535
        ) {
          if (strict)
            issue(
              "COLUMN_TOO_WIDE",
              "VARCHAR exceeds 65535 bytes in " + chars.charset,
            );
          else type = "mediumtext";
        }
      }
    }
    return { type, ...info };
  }
  function expression(
    e: Expression,
    type: string | undefined,
    inputs: TypedExpression[],
    issue: Issue,
  ): Attributes {
    const [a, b] = inputs;
    if (e.kind === "Collate") {
      const name = e.collation.join(".");
      if (pg) {
        if (
          type &&
          type !== "unknown" &&
          !textual.test(type) &&
          !catalog!.types.get(type)?.collatable
        )
          issue("NONCOLLATABLE_TYPE", "Cannot apply COLLATE to " + type);
        return {
          charset: encoding,
          collation: pgCollation(e.collation, issue),
          coercibility: 0,
        };
      }
      return {
        ...mysqlText(a.charset ?? connection.charset, name, {}, issue),
        coercibility: 0,
      };
    }
    if (e.kind === "Call" && e.usingCharset)
      return {
        ...mysqlText(e.usingCharset, undefined, connection, issue),
        coercibility: 2,
      };
    const fn = e.kind === "Call" ? e.name.at(-1)!.toLowerCase() : "";
    const compare =
      e.kind === "Binary" &&
      [
        "=",
        "<>",
        "!=",
        "<",
        ">",
        "<=",
        ">=",
        "LIKE",
        "NOT LIKE",
        "<=>",
      ].includes(e.operator);
    if (!compare && !pg && type && numeric.test(type)) {
      let unsigned = false;
      if (e.kind === "Cast")
        unsigned = /unsigned/i.test(
          e.dataType.name + " " + e.dataType.modifiers.join(" "),
        );
      else if (e.kind === "Call" && e.sqlJson?.returning)
        unsigned = /^unsigned/i.test(e.sqlJson.returning.name);
      else if (e.kind === "Group") unsigned = !!a?.unsigned;
      else if (e.kind === "Binary") {
        const op = e.operator;
        if (["+", "-", "*", "/", "DIV"].includes(op))
          unsigned =
            type === "decimal"
              ? !!a.unsigned && !!b.unsigned
              : !!(a.unsigned || b.unsigned);
        if (op === "-" && modes.has("NO_UNSIGNED_SUBTRACTION"))
          unsigned = false;
        if (op === "%" || op === "MOD") unsigned = !!a.unsigned;
        if (["&", "|", "^", "<<", ">>"].includes(op)) unsigned = true;
      } else if (e.kind === "Unary") unsigned = e.operator === "~";
      else if (["abs", "round", "ceil", "floor", "truncate"].includes(fn))
        unsigned = !!a?.unsigned;
      else if (fn === "crc32") unsigned = true;
      else if (e.kind === "Literal" && /^\d+$/.test(e.text))
        unsigned = BigInt(e.text) > 9223372036854775807n;
      return { unsigned };
    }

    if (
      !compare &&
      (!type ||
        (!textual.test(type) &&
          type !== "unknown" &&
          !catalog?.types.get(type)?.collatable))
    )
      return {};
    if (e.kind === "Literal") {
      const introducer = /^_(\w+)/.exec(e.text)?.[1];
      return {
        ...(introducer && !pg
          ? mysqlText(introducer, undefined, connection, issue)
          : connection),
        coercibility: 4,
      };
    }
    if (
      !pg &&
      ((e.kind === "Binary" && e.operator === "->>") || fn === "json_unquote")
    )
      return { charset: "utf8mb4", collation: "utf8mb4_bin", coercibility: 4 };
    if (!pg && ["sha2", "sha", "sha1", "md5", "hex"].includes(fn))
      return { ...connection, coercibility: 4 };
    if (e.kind === "Cast" && !pg)
      return {
        ...mysqlText(
          /character\s+set\s+(\S+)/i.exec(e.dataType.modifiers.join(" "))?.[1],
          undefined,
          connection,
          issue,
        ),
        coercibility: 2,
      };
    const operands =
      e.kind === "Case"
        ? inputs.filter(
            (_, i) =>
              i === (e.otherwise ? inputs.length - 1 : -1) ||
              ((i - (e.subject ? 2 : 1)) % 2 === 0 && i > 0),
          )
        : fn === "if"
          ? inputs.slice(1)
          : inputs;
    let best: Attributes | undefined;
    for (const arg of operands) {
      if (!arg.collation) continue;
      if (!best || arg.coercibility! < best.coercibility!) {
        best = arg;
        continue;
      }
      if (
        arg.coercibility !== best.coercibility ||
        arg.collation === best.collation
      )
        continue;
      if (pg && arg.coercibility !== 0) {
        if (arg.collation === dbColl) continue;
        if (best.collation === dbColl) {
          best = arg;
          continue;
        }
      }
      if (!pg && arg.coercibility !== 0) {
        if (best.charset === arg.charset) {
          if (best.collation?.endsWith("_bin")) continue;
          if (arg.collation.endsWith("_bin")) {
            best = arg;
            continue;
          }
          if (!compare) {
            best = {
              charset: arg.charset,
              collation: arg.charset + "_bin",
              coercibility: 1,
            };
            continue;
          }
        } else {
          if (arg.charset === "utf8mb4") {
            best = arg;
            continue;
          }
          if (best.charset === "utf8mb4") continue;
        }
      }
      issue(
        "COLLATION_CONFLICT",
        "Conflicting collations " + best.collation + " and " + arg.collation,
      );
    }
    return compare
      ? {}
      : best
        ? {
            charset: best.charset,
            collation: best.collation,
            coercibility: best.coercibility,
          }
        : { ...connection, coercibility: 4 };
  }
  function assignment(
    e: Expression,
    tree: TypedExpression,
    dest: Attributes & { type: string },
    isDefault: boolean,
    issue: Issue,
    risks: string[],
  ) {
    if (pg) return;
    const bits = widths.get(dest.type);
    if (bits && dest.unsigned !== undefined) {
      const raw =
        e.kind === "Unary" && e.operator === "-" && e.operand.kind === "Literal"
          ? "-" + e.operand.text
          : e.kind === "Literal"
            ? e.text.replace(/^'|'$/g, "")
            : "";
      if (/^-?\d+$/.test(raw)) {
        const n = BigInt(raw),
          bound = 1n << BigInt(bits - (dest.unsigned ? 0 : 1));
        if (n >= bound || n < (dest.unsigned ? 0n : -bound)) {
          if (isDefault)
            issue(
              "INTEGER_OUT_OF_RANGE",
              "Default exceeds the range of " + dest.type,
            );
          if (!risks.includes("overflow")) risks.push("overflow");
        }
      } else if (
        tree.unsigned !== undefined &&
        tree.unsigned !== dest.unsigned &&
        (dest.unsigned || (widths.get(tree.type ?? "") ?? 64) >= bits)
      )
        risks.push("signedness");
    }
    if (
      dest.charset &&
      tree.charset &&
      dest.charset !== tree.charset &&
      dest.charset !== "utf8mb4"
    )
      risks.push("character-conversion");
    if (!isDefault || e.kind !== "Literal") return;
    if (
      risks.includes("truncation") &&
      tree.length !== undefined &&
      e.text.startsWith("'")
    )
      issue("DEFAULT_TOO_LONG", "Default is wider than the destination column");
    if (e.text.startsWith("'") && dest.charset) {
      const value = e.text.slice(1, -1);
      if (
        (dest.charset === "ascii" && /[^\x00-\x7f]/.test(value)) ||
        (["utf8mb3", "ucs2"].includes(dest.charset) &&
          /[\u{10000}-\u{10ffff}]/u.test(value))
      )
        issue(
          "UNREPRESENTABLE_CHARACTER",
          "Default cannot be represented in " + dest.charset,
        );
    }
    const date = /^'(\d{4})-(\d\d)-(\d\d)(?: .*?)?'$/.exec(e.text);
    if (date && ["date", "datetime", "timestamp"].includes(dest.type)) {
      const [y, m, d] = date.slice(1).map(Number),
        zero = !(y || m || d);
      const blocked = zero
        ? modes.has("NO_ZERO_DATE")
        : (!m || !d) && modes.has("NO_ZERO_IN_DATE");
      const invalid =
        m > 12 ||
        d > 31 ||
        (m > 0 &&
          !modes.has("ALLOW_INVALID_DATES") &&
          d > new Date(Date.UTC(y, m, 0)).getUTCDate());
      if (invalid || (blocked && strict))
        issue(
          "INVALID_DATE_DEFAULT",
          "Invalid date default for the configured SQL mode",
        );
      else if (blocked) risks.push("date-coercion");
    }
  }
  return {
    increment: pg ? 4 : (target.divPrecisionIncrement ?? 4),
    db,
    connection,
    normal,
    types: catalog?.types,
    typeName,
    modes,
    strict,
    table,
    column,
    expression,
    assignment,
  };
}
