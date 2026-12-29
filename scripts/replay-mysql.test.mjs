import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

function replay(...records) {
  return spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./replay-mysql.mjs", import.meta.url))],
    {
      encoding: "utf8",
      input: records.map((row) => JSON.stringify(row)).join("\n"),
    },
  );
}
const current =
  "CREATE TABLE sample_value(id INT NOT NULL AUTO_INCREMENT, `user` INT DEFAULT NULL,n INT GENERATED ALWAYS AS ((`user` + 1)) STORED, PRIMARY KEY(id)) ENGINE=InnoDB AUTO_INCREMENT=100 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;";
const desired =
  "CREATE TABLE sample_value(id INT AUTO_INCREMENT PRIMARY KEY,user INT,n INT AS (user + 1) STORED);";
const options = {
  mysqlTableDefaults: {
    engine: "InnoDB",
    charset: "utf8mb4",
    collation: "utf8mb4_0900_ai_ci",
  },
};
test("replay portable SHOW CREATE on each MySQL target and detect real changes", () => {
  const run = replay(
    { current, desired, options },
    {
      current,
      desired: desired.replace("+ 1", "+ 2"),
      options,
      expected: "change",
    },
    {
      current,
      desired: desired.replace(");", ") AUTO_INCREMENT=50;"),
      options,
      expected: "review",
    },
  );
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(result), ["8.4", "9.7", "26.7", "26.10"]);
  for (const counts of Object.values(result))
    assert.deepEqual(counts, { empty: 1, change: 1, review: 1, error: 0 });
});
test("fail closed and keep SQL out of replay logs", () => {
  for (const run of [
    replay(),
    replay({ current }),
    replay({ current, desired, version: "8.4", options, expected: "change" }),
    replay({ current, desired: "bad sample_value SQL" }),
  ]) {
    assert.equal(run.status, 1);
    assert.doesNotMatch(run.stdout + run.stderr, /sample_value/);
  }
});
