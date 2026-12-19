import { DDLKit } from "sql-ddl-kit";
import { diff } from "sql-ddl-kit-diff";
import { jsonSchema } from "sql-ddl-kit-json-schema";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

for (const dialect of ["mysql", "postgresql"]) {
  const kit = new DDLKit({ dialect }).use(jsonSchema).use(diff);
  const source = Array.from(
    { length: 50 },
    (_, i) =>
      `CREATE TABLE t${i}(id INT PRIMARY KEY, title VARCHAR(150), payload JSON);`,
  ).join("\n");
  const desired = source + "\nCREATE INDEX by_title ON t49(title);";
  const a = kit.buildSchema(source),
    b = kit.buildSchema(desired);
  function run(from, to) {
    return [
      kit.validate(to).valid,
      Object.keys(kit.jsonSchema(to).schemas).length,
      kit.diff(from, to).sql,
    ];
  }
  const sql = () => run(source, desired),
    model = () => run(a, b);
  assert.deepEqual(model(), sql());
  const times = [[], []];
  for (let i = 0; i < 14; i++) {
    for (const n of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      (n ? model : sql)();
      if (i >= 3) times[n].push(performance.now() - start);
    }
  }
  const [raw, prepared] = times.map((t) =>
    Number(t.sort((a, b) => a - b)[5].toFixed(2)),
  );
  console.log({
    dialect,
    tables: 50,
    runs: 11,
    rawMs: raw,
    preparedMs: prepared,
  });
}
