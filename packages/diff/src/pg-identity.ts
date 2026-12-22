import { MigrationReviewError } from "./review-error.js";
import type { AlterAction, Constraint, Span } from "sql-ddl-kit";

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
