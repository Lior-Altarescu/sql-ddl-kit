const literal = (s: string) =>
  "E'" + s.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";
export function dropOverlap(table: string, column: string) {
  const body = `
DECLARE k pg_catalog.name;
BEGIN
  LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE;
  SELECT conname INTO STRICT k FROM pg_catalog.pg_constraint
    WHERE conrelid = ${literal(table)}::pg_catalog.regclass AND contype = 'x'
    AND conparentid = 0 AND pg_catalog.pg_get_constraintdef(oid) =
      pg_catalog.format('EXCLUDE USING gist (%I WITH &&)', ${literal(column)}::pg_catalog.text);
  EXECUTE pg_catalog.format('ALTER TABLE %s DROP CONSTRAINT %I', ${literal(table)}, k);
END;
`;
  let tag = "$overlap$";
  while (body.includes(tag)) tag = "$x" + tag.slice(1);
  return "DO " + tag + body + tag + ";";
}
