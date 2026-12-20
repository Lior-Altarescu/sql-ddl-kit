import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  rmdirSync,
} from "node:fs";
import { homedir } from "node:os";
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
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function cached(path, hash) {
  try {
    const bytes = readFileSync(path);
    if (digest(bytes) === hash) return bytes;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}

const wait = new Int32Array(new SharedArrayBuffer(4));
function fetchFile(url, temp) {
  // Older curl versions do not retry TCP and DNS failures with --retry.
  // Write directly to a private file so partial responses cannot concatenate.
  for (let attempt = 0; ; attempt++) {
    try {
      execFileSync("curl", [
        "-q",
        "-fsSL",
        "--proto",
        "=https",
        "--retry",
        "3",
        "--connect-timeout",
        "10",
        "--max-time",
        "30",
        "--output",
        temp,
        url,
      ]);
      return readFileSync(temp);
    } catch (e) {
      if (attempt >= 3 || ![5, 6, 7, 18, 52, 55, 56].includes(e.status))
        throw e;
      Atomics.wait(wait, 0, 0, 250 * 2 ** attempt);
    }
  }
}

// Content-addressed so different suites and database versions can safely
// share downloads. Never execute a cache entry without verifying its hash.
export function download(url, path, hash) {
  assert.match(hash, /^[0-9a-f]{64}$/);
  const dir =
    process.env.KIT_FIXTURE_CACHE ||
    join(
      process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
      "sql-ddl-kit",
      "fixtures",
    );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, hash);
  const bytes = cached(file, hash) ?? cached(path, hash);
  if (bytes) return bytes.toString();
  // Coalesce simultaneous misses. After interruption the lock may remain.
  // A bounded wait then permits independent, atomic downloads.
  const lock = file + ".lock";
  let owner = false;
  try {
    mkdirSync(lock);
    owner = true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  let staging;
  try {
    for (let i = 0; !owner && i < 100; i++) {
      Atomics.wait(wait, 0, 0, 100);
      const hit = cached(file, hash);
      if (hit) return hit.toString();
    }
    const hit = cached(file, hash);
    if (hit) return hit.toString();
    staging = mkdtempSync(file + ".");
    const temp = join(staging, "body");
    const body = fetchFile(url, temp);
    assert.equal(digest(body), hash, path);
    renameSync(temp, file);
    return body.toString();
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
    if (owner) rmdirSync(lock);
  }
}
