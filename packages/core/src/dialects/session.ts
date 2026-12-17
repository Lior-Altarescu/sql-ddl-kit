import type { Dialect, Target } from "./index.js";
import { sqlModes } from "./settings.js";
export type Setting = {
  key:
    | "sql_mode"
    | "div_precision_increment"
    | "standard_conforming_strings"
    | "search_path"
    | "names";
  schemas?: string[];
  value: string;
  collation?: string;
};
export function setting(parts: string[], pg: boolean): Setting | undefined {
  // Both parser and lexer dispatch only statements beginning with SET.
  let i = 1;
  const eat = (s: string) => parts[i]?.toUpperCase() === s && !!parts[i++];
  eat("SESSION");
  if (!pg && eat("@")) {
    if (!eat("@")) return;
    if (eat("SESSION") && !eat(".")) return;
  }
  const key = parts[i++]?.toLowerCase();
  const unquote = (s: string) => s.replace(/^['"`]|['"`]$/g, "");
  if (!pg && key === "names") {
    if (!parts[i]) return;
    const value = unquote(parts[i++]);
    let collation;
    if (eat("COLLATE")) {
      if (!parts[i]) return;
      collation = unquote(parts[i++]);
    }
    if (i === parts.length) return { key, value, collation };
    return;
  }
  if (!eat("=") && !(pg && eat("TO"))) return;
  if (pg && key === "search_path") {
    const entries = parts.slice(i);
    if (
      !entries.length ||
      entries.length % 2 === 0 ||
      entries.some((s, j) =>
        j % 2
          ? s !== ","
          : !/^([a-z_][a-z_0-9$]*|"([^"]|"")*"|'([^']|'')*')$/i.test(s),
      )
    )
      return;
    if (entries.length === 1 && /^default$/i.test(entries[0]))
      return { key, value: "DEFAULT", schemas: [] };
    const schemas = entries
      .filter((_, j) => j % 2 === 0)
      .flatMap((s) =>
        s.startsWith("'")
          ? unquote(s)
              .split(",")
              .map((v) => v.trim())
          : [s],
      )
      .map((s) =>
        s.startsWith('"') ? unquote(s).replaceAll('""', '"') : s.toLowerCase(),
      );
    return { key, value: schemas.join(","), schemas };
  }
  if (i + 1 !== parts.length) return;
  const value = unquote(parts[i]);
  if (
    pg &&
    key === "standard_conforming_strings" &&
    /^(on|off|true|false|0|1|default)$/i.test(value)
  )
    return { key, value };
  if (
    !pg &&
    key === "sql_mode" &&
    (/^[\x27"]/.test(parts[i]) || /^default$/i.test(value))
  )
    return { key, value };
  if (
    !pg &&
    key === "div_precision_increment" &&
    /^\d+$/.test(value) &&
    Number(value) <= 30
  )
    return { key, value };
}
export function lexicalSetting(d: Dialect, s: Setting) {
  if (s.key === "sql_mode")
    d.modes = sqlModes(/^default$/i.test(s.value) ? undefined : s.value);
  if (s.key === "standard_conforming_strings")
    d.standardConformingStrings = !/^(off|false|0)$/i.test(s.value);
}
export function withSetting(target: Target, s: Setting): Target {
  if (s.key === "search_path") return target;
  if (target.dialect === "postgresql")
    return {
      ...target,
      standardConformingStrings: !/^(off|false|0)$/i.test(s.value),
    };
  if (s.key === "names")
    return {
      ...target,
      connectionCharacterSet: s.value,
      connectionCollation: s.collation,
    };
  if (s.key === "div_precision_increment")
    return { ...target, divPrecisionIncrement: Number(s.value) };
  return {
    ...target,
    sqlMode: /^default$/i.test(s.value) ? undefined : s.value,
  };
}
