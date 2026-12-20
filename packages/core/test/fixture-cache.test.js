import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { download } from "./real/fetch.js";

test(
  "fixture cache retries refused connections and only serves pinned bytes",
  { skip: process.platform === "win32" },
  (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "kit-fixtures-"));
    const dir = join(tmp, "cache");
    const oldPath = process.env.PATH,
      oldCache = process.env.KIT_FIXTURE_CACHE;
    t.after(() => {
      process.env.PATH = oldPath;
      if (oldCache === undefined) delete process.env.KIT_FIXTURE_CACHE;
      else process.env.KIT_FIXTURE_CACHE = oldCache;
      rmSync(tmp, { recursive: true, force: true });
    });
    process.env.PATH = tmp + ":" + oldPath;
    process.env.KIT_FIXTURE_CACHE = dir;
    const mock = join(tmp, "curl");
    writeFileSync(
      mock,
      `#!/bin/sh
while [ "$1" != "--output" ]; do shift || exit 2; done
if [ ! -f "$KIT_FIXTURE_CACHE/attempt" ]; then
  touch "$KIT_FIXTURE_CACHE/attempt"
  printf partial >"$2"
  exit 7
fi
printf fixture >"$2"
`,
      { mode: 0o700 },
    );
    const hash = createHash("sha256").update("fixture").digest("hex");
    const file = join(dir, hash);
    const get = () =>
      download("https://test.invalid", join(tmp, "fixture.sql"), hash);
    assert.equal(get(), "fixture");
    assert.equal(readFileSync(file, "utf8"), "fixture");
    writeFileSync(mock, "#!/bin/sh\nexit 22\n");
    assert.equal(get(), "fixture");
    writeFileSync(file, "corrupt");
    assert.throws(get, (e) => e.status === 22);
    writeFileSync(
      mock,
      `#!/bin/sh
while [ "$1" != "--output" ]; do shift || exit 2; done
printf unverified >"$2"
`,
    );
    assert.throws(get, { code: "ERR_ASSERTION" });
    assert.equal(readFileSync(file, "utf8"), "corrupt");
    assert.deepEqual(readdirSync(dir).sort(), [hash, "attempt"].sort());
  },
);
