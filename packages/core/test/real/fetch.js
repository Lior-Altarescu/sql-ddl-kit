import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { join } from "node:path";
const quartz =
  "https://raw.githubusercontent.com/quartz-scheduler/quartz/05a497eaed11eb40b8b9a9f98783e30012a199d4/quartz/src/main/resources/org/quartz/impl/jdbcjobstore/";
const mattermost =
  "https://raw.githubusercontent.com/mattermost/mattermost/58bd34fd34cbd7d3da777d627b6cffdf8a532930/server/channels/db/migrations/";
export function fixtures(db, cache) {
  const hashes = JSON.parse(
    readFileSync(new URL(db + ".json", import.meta.url)),
  );
  return Object.entries(hashes).map(([file, hash]) => {
    const path = join(cache, file);
    const url = file.includes("-")
      ? mattermost + db + "/" + file.slice(db.length + 1)
      : quartz + "tables_" + file;
    return { file, sql: download(url, path, hash) };
  });
}
export function download(url, path, hash) {
  const body = existsSync(path)
    ? readFileSync(path)
    : execFileSync("curl", ["-fsSL", "--retry", "3", url]);
  assert.equal(createHash("sha256").update(body).digest("hex"), hash, path);
  if (!existsSync(path)) writeFileSync(path, body);
  return body.toString();
}
