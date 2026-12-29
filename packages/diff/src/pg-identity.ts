import { MigrationReviewError } from "./review-error.js";
import type { AlterAction, Column, Constraint, Span } from "sql-ddl-kit";

type Identity = Extract<Constraint, { kind: "Identity" }>;
// A constrained subset of already parsed options. Never restart a live sequence.
function values(options: string) {
  const parts: Record<string, string> = {};
  let rest = options.trim();
  while (rest) {
    const match =
      /^(?:(?:NO\s+)?(CYCLE)|NO\s+(MINVALUE|MAXVALUE)|(MINVALUE|MAXVALUE|START(?:\s+WITH)?|INCREMENT(?:\s+BY)?|CACHE)\s+[+-]?\d+)(?=\s|$)/i.exec(
        rest,
      );
    if (!match) return;
    parts[(match[1] ?? match[2] ?? match[3]).split(/\s/)[0].toUpperCase()] =
      match[0]
        .toUpperCase()
        .replace(/\s+/g, " ")
        .replace(/ (WITH|BY) /, " ")
        .replace(/ ([+-]?)(\d+)$/, (_, sign, digits) => {
          const magnitude = digits.replace(/^0+(?=.)/, "");
          return (
            " " + (sign === "-" && magnitude !== "0" ? "-" : "") + magnitude
          );
        });
    rest = rest.slice(match[0].length).trimStart();
  }
  return parts;
}
// Option order and optional BY/WITH syntax do not affect pg_sequence.
// Leave unsupported options (for example SEQUENCE NAME) untouched.
export function normalizeIdentityOptions(options: string) {
  const parts = values(options);
  return parts ? Object.values(parts).sort().join(" ") : options;
}

export function identityActions(
  old: Identity | undefined,
  next: Identity,
  name: string,
  span: Span,
  required: boolean,
): AlterAction[] {
  if (!old) {
    const actions: AlterAction[] = [];
    if (!required) actions.push({ ...span, kind: "SetNotNull", name });
    actions.push({ ...span, kind: "AddIdentity", name, identity: next });
    return actions;
  }
  if (old.name !== next.name)
    throw new MigrationReviewError("Changing identity metadata");
  const generation =
    old.generation === next.generation ? undefined : next.generation;
  const options = values(next.options);
  const before = values(old.options);
  if (!options || !before)
    throw new MigrationReviewError("Changing these identity options");
  for (const [key, value] of Object.entries(before)) {
    if (!(key in options))
      throw new MigrationReviewError("Resetting identity options");
    if (options[key] === value) delete options[key];
  }
  return [{ ...span, kind: "SetIdentity", name, generation, options }];
}

// Only called on isolated, normalized catalog/request pairs. Do not use
// sequence last_value here. Runtime changes are independent of schema drift.
const limits = new Map([
  ["SMALLINT", ["-32768", "32767"]],
  ["INT", ["-2147483648", "2147483647"]],
  ["BIGINT", ["-9223372036854775808", "9223372036854775807"]],
]);
export function alignPgIdentity(current: Column, desired: Column) {
  const type = current.dataType.name;
  if (
    !current.dataType.builtIn ||
    !desired.dataType.builtIn ||
    type !== desired.dataType.name
  )
    return;
  const bounds = limits.get(type);
  for (const c of desired.constraints) {
    if (c.kind === "Identity" && bounds) {
      const old = current.constraints.find((k) => k.kind === "Identity");
      if (!old) continue;
      const args = values(c.options);
      if (!args) continue;
      const descending = args.INCREMENT?.startsWith("INCREMENT -");
      const min = descending ? bounds[0] : "1",
        max = descending ? "-1" : bounds[1];
      const defaults: Record<string, string> = {
        MINVALUE: "MINVALUE " + min,
        MAXVALUE: "MAXVALUE " + max,
        INCREMENT: "INCREMENT 1",
        CACHE: "CACHE 1",
        CYCLE: "NO CYCLE",
      };
      // START defaults to the selected bound, including explicit MIN/MAXVALUE.
      for (const k of ["MINVALUE", "MAXVALUE"]) {
        if (args[k] === "NO " + k) args[k] = defaults[k];
      }
      defaults.START =
        "START " +
        (descending
          ? (args.MAXVALUE ?? defaults.MAXVALUE)
          : (args.MINVALUE ?? defaults.MINVALUE)
        ).split(" ")[1];
      // Preserve review for an omitted non-default option.
      const observed = values(old.options);
      if (
        observed &&
        Object.keys(defaults).every(
          (k) => observed[k] && (args[k] || observed[k] === defaults[k]),
        )
      )
        c.options = Object.values({ ...defaults, ...args })
          .sort()
          .join(" ");
    }
  }
}
