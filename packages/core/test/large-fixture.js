import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
export function fixture(dialect, cache) {
  const file = process.env.ZABBIX_DEB || cache + "/scripts.deb";
  if (!process.env.ZABBIX_DEB && !existsSync(file))
    execFileSync("curl", [
      "-fsSL",
      "--retry",
      "2",
      "-o",
      file,
      "https://repo.zabbix.com/zabbix/7.0/debian/pool/main/z/zabbix/zabbix-sql-scripts_7.0.9-1%2Bdebian12_all.deb",
    ]);
  assert.equal(
    createHash("sha256").update(readFileSync(file)).digest("hex"),
    "a03029c3c56389e5231a640dcb408cfdd4f1ec5c6a514e9bd96cc57f0964a895",
  );
  const path =
    cache + "/usr/share/zabbix-sql-scripts/" + dialect + "/server.sql.gz";
  if (!existsSync(path)) execFileSync("dpkg-deb", ["-x", file, cache]);
  const src = gunzipSync(readFileSync(path)).toString();
  const end = src.search(/^INSERT/m);
  assert(end > 0);
  const ddl =
    src.slice(0, end) + src.match(/^ALTER TABLE .*$/gm).join("\n") + "\n";
  assert.equal(
    createHash("sha256").update(ddl).digest("hex"),
    dialect === "mysql"
      ? "c4a2831432ab7cacb6f9cdd8ffd7c0d40eb2ad594d7ac1d5b10b6f74516a693f"
      : "b280236b6d815bd01e8f5a9a4e23f9294c866b1d014b1d8f9c90d7d9f317be42",
  );
  return ddl;
}
