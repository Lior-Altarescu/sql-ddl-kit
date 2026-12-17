import { resolveDialect, type Target } from "../dialects/index.js";
import pg18 from "./postgres-18.js";
import pg19 from "./postgres-19.js";
import my97 from "./mysql-9.7.js";
import my267 from "./mysql-26.7.js";
import my2610 from "./mysql-26.10.js";

export interface FunctionSignature {
  schema?: string;
  visible?: boolean;
  name: string;
  kind: "scalar" | "aggregate" | "window" | "procedure" | "internal" | "table";
  generated: "allowed" | "disallowed" | "unknown";
  minArgs: number;
  maxArgs: number | null;
  arities?: number[];
  step?: number;
  parameters?: string[];
  variadic?: string;
  returns?: string;
  sampleReturnType?: string;
  volatility?: "immutable" | "stable" | "volatile";
  extension?: string;
  returnsSet?: boolean;
}
const snapshots: Record<string, string> = {
  "18": pg18,
  "19": pg19,
  "9.7": my97,
  "26.7": my267,
  "26.10": my2610,
};
const windowNames = new Set(
  "cume_dist dense_rank first_value lag last_value lead nth_value ntile percent_rank rank row_number".split(
    " ",
  ),
);
export function decodeMysqlProbe(row: string): FunctionSignature {
  const [raw, probe, sampleReturnType] = row.split("|"),
    name = raw.toLowerCase(),
    codes = probe.split(",");
  // 1582 and 1064 are arity and grammar errors for these simple calls.
  const arities = codes.flatMap((code, i) =>
    ["1582", "1064"].includes(code) ? [] : [i],
  );
  const kind = windowNames.has(name)
    ? "window"
    : codes.includes("1111")
      ? "aggregate"
      : codes.includes("3566")
        ? "internal"
        : name === "json_table"
          ? "table"
          : "scalar";
  const generated =
    kind !== "scalar" ||
    name === "match" ||
    codes.includes("3763") ||
    codes.includes("3102") ||
    codes.includes("6484")
      ? "disallowed"
      : codes.includes("0")
        ? "allowed"
        : "unknown";
  const paired =
    /^json_(object|set|insert|replace|array_append|array_insert)$/.test(name);
  const unbounded = paired || arities.includes(9) || name === "json_object";
  const fn: FunctionSignature = {
    name,
    kind,
    generated,
    minArgs: arities[0] ?? 0,
    maxArgs: unbounded ? null : (arities.at(-1) ?? null),
    ...(paired ? { step: 2 } : {}),
    ...(sampleReturnType ? { sampleReturnType } : {}),
  };
  if (!unbounded && arities.length) fn.arities = arities;
  if (["md5", "sha", "sha1"].includes(name))
    Object.assign(fn, { minArgs: 1, maxArgs: 1 });
  if (
    /^(now|current_time|current_timestamp|localtime|localtimestamp|curtime|utc_time|utc_timestamp|sysdate)$/.test(
      name,
    )
  )
    Object.assign(fn, { maxArgs: 1, arities: [0, 1] });
  return fn;
}
export function decodePostgresSignature(row: string): FunctionSignature {
  const [name, k, v, set, defaults, variadic, returns, extension, args] =
    row.split("|");
  const parameters = args ? args.split(";") : [];
  const kind =
    k === "a"
      ? "aggregate"
      : k === "w"
        ? "window"
        : k === "p"
          ? "procedure"
          : "scalar";
  return {
    name,
    kind,
    volatility: v === "i" ? "immutable" : v === "s" ? "stable" : "volatile",
    returnsSet: set === "1",
    generated:
      kind === "scalar" && set === "0" && v === "i" ? "allowed" : "disallowed",
    minArgs: Math.max(0, parameters.length - Number(defaults)),
    maxArgs: variadic ? null : parameters.length,
    parameters,
    returns,
    ...(extension ? { extension } : {}),
    ...(variadic ? { variadic } : {}),
  };
}
export function acceptsArity(fn: FunctionSignature, n: number) {
  return (
    n >= fn.minArgs &&
    (fn.maxArgs === null || n <= fn.maxArgs) &&
    (!fn.step || (n - fn.minArgs) % fn.step === 0) &&
    (!fn.arities || fn.arities.includes(n))
  );
}
function load(target: Target) {
  const { version } = resolveDialect(target),
    pg = target.dialect === "postgresql";
  const byName = new Map<string, FunctionSignature[]>(),
    casts = new Set<string>();
  function add(fn: FunctionSignature) {
    const entries = byName.get(fn.name) ?? [];
    entries.push(fn);
    byName.set(fn.name, entries);
  }
  for (const line of snapshots[version].split("\n")) {
    if (line.startsWith("@cast|")) {
      casts.add(line.slice(6));
      continue;
    }
    add(pg ? decodePostgresSignature(line) : decodeMysqlProbe(line));
  }
  // These PostgreSQL constructs have function syntax but no pg_proc entry.
  if (pg)
    for (const name of [
      "coalesce",
      "nullif",
      "greatest",
      "least",
      "position",
      "trim",
      "current_date",
      "current_time",
      "current_timestamp",
      "localtime",
      "localtimestamp",
      "current_user",
      "session_user",
      "user",
    ]) {
      const clock =
        name.startsWith("current_") ||
        ["localtime", "localtimestamp", "session_user", "user"].includes(name);
      if (!byName.has(name))
        add({
          name,
          kind: "scalar",
          generated: clock ? "disallowed" : "allowed",
          volatility: clock ? "stable" : "immutable",
          minArgs: clock ? 0 : name === "nullif" ? 2 : 1,
          maxArgs: clock
            ? /time/.test(name)
              ? 1
              : 0
            : name === "nullif"
              ? 2
              : null,
        });
    }
  return { version, byName, casts };
}
const cache = new Map<string, ReturnType<typeof load>>();
export function registry(target: Target) {
  const { version } = resolveDialect(target);
  if (!cache.has(version)) cache.set(version, load(target));
  const base = cache.get(version)!;
  if (
    target.dialect !== "postgresql" ||
    (!target.plugins?.length && !target.catalogCollations)
  )
    return base;
  const byName = new Map(base.byName);
  if (target.catalogCollations)
    for (const [name, entries] of byName)
      byName.set(
        name,
        entries.filter((f) => !f.extension),
      );
  for (const plugin of target.plugins ?? [])
    for (const fn of plugin.functions ?? []) {
      byName.set(fn.name, [
        ...(byName.get(fn.name) ?? []),
        { ...fn, extension: plugin.extension },
      ]);
    }
  return { ...base, byName };
}
export function inOtherVersion(target: Target, name: string) {
  const dialect = resolveDialect(target);
  const prefix = (target.dialect === "mysql" ? name.toUpperCase() : name) + "|";
  return dialect.versions.some(
    (v) =>
      v !== dialect.version &&
      (snapshots[v].startsWith(prefix) || snapshots[v].includes("\n" + prefix)),
  );
}
export function getFunctions(
  target: Target,
  name?: string,
): FunctionSignature[] {
  const { byName } = registry(target);
  return structuredClone(
    name === undefined
      ? [...byName.values()].flat()
      : (byName.get(name) ?? byName.get(name.toLowerCase()) ?? []),
  );
}
