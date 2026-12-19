// The source describes additive GRANTs on a newly-created relation. An owner
// already has all ordinary privileges, even if one is granted explicitly.
// Do not revoke an owner's implicit privileges as a GRANT disappears.
const literal = (s: string) =>
  "E'" + s.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";

export const tablePrivileges = new Set([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
  "MAINTAIN",
]);

export function revokePrivilege(
  table: string,
  role: string,
  permission: string,
  quotedRole: string,
) {
  const body = `
BEGIN
  IF (SELECT pg_catalog.pg_get_userbyid(relowner) FROM pg_catalog.pg_class
      WHERE oid = ${literal(table)}::pg_catalog.regclass) <> ${literal(role)} THEN
    REVOKE ${permission} ON TABLE ${table} FROM ${quotedRole} RESTRICT;
  END IF;
END;
`;
  let tag = "$privilege$";
  while (body.includes(tag)) tag = "$x" + tag.slice(1);
  return "DO " + tag + body + tag + ";";
}
