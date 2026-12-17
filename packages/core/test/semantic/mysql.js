import { validateSchema } from "../../dist/index.js";
import assert from "node:assert/strict";
// Compare the public validator with fresh server results, not just the snapshot.
export function compareMySQL(data, target) {
  let checked = 0;
  const mismatch = [];
  for (const line of data.split("\n")) {
    const [name, results] = line.split("|");
    for (const [n, code] of results.split(",").entries()) {
      if (!["0", "1582", "3763", "1111", "3102", "3566", "6484"].includes(code))
        continue;
      let expr = name + "(" + Array(n).fill("x").join(",") + ")";
      if (name === "CAST") expr = "CAST(x AS CHAR)";
      if (name === "EXTRACT") expr = "EXTRACT(YEAR FROM x)";
      const sql =
        "CREATE TABLE t(x INT,y TEXT GENERATED ALWAYS AS (" +
        expr +
        ") STORED);";
      let result;
      try {
        result = validateSchema(sql, target);
      } catch (err) {
        mismatch.push([expr, err.message]);
        continue;
      }
      if (result.valid !== (code === "0"))
        mismatch.push([expr, code, result.diagnostics[0]?.code]);
      checked++;
    }
  }
  assert.deepEqual(mismatch, []);
  return checked;
}
