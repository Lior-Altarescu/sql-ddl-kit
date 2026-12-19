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
    if (!match)
      throw new Error("Changing these identity options requires manual review");
    parts[(match[1] ?? match[2] ?? match[3]).split(/\s/)[0].toUpperCase()] =
      match[0];
    rest = rest.slice(match[0].length).trimStart();
  }
  return parts;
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
  const generation =
    old.generation === next.generation ? undefined : next.generation;
  const options = values(next.options);
  const before = values(old.options);
  for (const [key, value] of Object.entries(before)) {
    if (!(key in options))
      throw new Error("Resetting identity options requires manual review");
    if (options[key] === value) delete options[key];
  }
  if (!generation && !Object.keys(options).length)
    throw new Error("Changing identity metadata requires manual review");
  return [{ ...span, kind: "SetIdentity", name, generation, options }];
}
