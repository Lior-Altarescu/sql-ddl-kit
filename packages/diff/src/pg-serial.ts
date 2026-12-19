import type { Column } from "sql-ddl-kit";
const widths = new Map([
  ["serial", "int"],
  ["smallserial", "smallint"],
  ["bigserial", "bigint"],
]);
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const literal = (s: string) =>
  "E'" + s.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";

// Only expand a parser-verified type transition. No inferred name for a live sequence.
export function serialTransition(
  table: string[],
  column: string,
  old: Column,
  next: Column,
  transactional: boolean,
  primary: boolean,
) {
  const a = old.dataType,
    b = next.dataType;
  const source = a.builtIn && widths.get(a.name);
  const dest = b.builtIn && widths.get(b.name);
  const resize =
    !!dest && ["smallint", "int", "bigint"].includes(a.name) && a.name !== dest;
  if (a.name === b.name || (!source && !dest)) return;
  if (
    !transactional ||
    a.dimensions.length ||
    b.dimensions.length ||
    !a.builtIn ||
    !b.builtIn ||
    (source
      ? b.name !== source && b.name !== "text"
      : !resize && a.name !== dest) ||
    [...old.constraints, ...next.constraints].some((c) =>
      ["Generated", "Identity", "Default"].includes(c.kind),
    )
  )
    throw new Error(
      "Changing a PostgreSQL serial type requires a transaction and a supported scalar conversion",
    );
  const name = table.map(quote).join(".");
  const col = quote(column);
  const path = literal(name),
    attr = literal(column);
  const nullable =
    !primary && !next.constraints.some((c) => c.kind === "NotNull");
  const seqName = table.at(-1) + "_" + column + "_seq";
  const body = source
    ? `
  seq := pg_catalog.pg_get_serial_sequence(${path}, ${attr})::pg_catalog.regclass;
  IF seq IS NULL OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_attrdef d
    JOIN pg_catalog.pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE d.adrelid=${path}::pg_catalog.regclass AND a.attname=${attr}
      AND pg_catalog.pg_get_expr(d.adbin,d.adrelid) = pg_catalog.format('nextval(%L::regclass)',seq::pg_catalog.text)
  ) THEN RAISE EXCEPTION 'Missing or changed serial sequence'; END IF;
  ALTER TABLE ${name} ALTER COLUMN ${col} DROP DEFAULT;
  EXECUTE pg_catalog.format('DROP SEQUENCE %s RESTRICT',seq);${b.name === "text" ? "\n  ALTER TABLE " + name + " ALTER COLUMN " + col + " TYPE TEXT;" : ""}${nullable ? "\n  ALTER TABLE " + name + " ALTER COLUMN " + col + " DROP NOT NULL;" : ""}`
    : `
  IF pg_catalog.octet_length(${literal(seqName)}::pg_catalog.text)>63 OR pg_catalog.pg_get_serial_sequence(${path},${attr}) IS NOT NULL THEN
    RAISE EXCEPTION 'Serial sequence conflict';
  END IF;${resize ? "\n  ALTER TABLE " + name + " ALTER COLUMN " + col + " TYPE " + dest + ";" : ""}
  ALTER TABLE ${name} ALTER COLUMN ${col} SET NOT NULL;
  SELECT pg_catalog.format('%I.%I',n.nspname,${literal(seqName)}) INTO STRICT new_name
    FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class t ON n.oid=t.relnamespace
    WHERE t.oid=${path}::pg_catalog.regclass;
  EXECUTE pg_catalog.format('CREATE SEQUENCE %s AS ${dest} OWNED BY %s.%I',new_name,${path},${attr});
  seq := new_name::pg_catalog.regclass;
  PERFORM pg_catalog.setval(seq,GREATEST(1,COALESCE(pg_catalog.max(${col})::pg_catalog.int8,0)+1),false) FROM ${name};
  EXECUTE pg_catalog.format('ALTER TABLE %s ALTER COLUMN %I SET DEFAULT pg_catalog.nextval(%L::pg_catalog.regclass)',${path},${attr},new_name);`;
  const block = `
DECLARE seq pg_catalog.regclass; new_name pg_catalog.text;
BEGIN
  LOCK TABLE ${name} IN ACCESS EXCLUSIVE MODE;${body}
END;
`;
  let tag = "$serial$";
  while (block.includes(tag)) tag = "$x" + tag.slice(1);
  return "DO " + tag + block + tag;
}
