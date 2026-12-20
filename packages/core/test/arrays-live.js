import assert from "node:assert/strict";
import { connect } from "./live-client.js";
import { parse, generate, inferExpression } from "../dist/index.js";
const [id, image] = process.argv.slice(2),
  target = { dialect: "postgresql", version: image.split(":")[1] };
const { sql: run, close } = await connect(id, image);
try {
  const columns = { a: "int[][]", lo: "int", hi: "int", j: "jsonb" };
  const cols = "a int[][],lo int,hi int,j jsonb";
  const expressions = [
    "a[lo:hi]",
    "a[:hi]",
    "a[lo:]",
    "a[:]",
    "a[lo::int:hi+1]",
    "a[lo][hi]",
    "a[lo:hi][2]",
    "a[2][:]",
    "(a[:])[1]",
    "array[[lo, hi],[hi,lo]]",
    "(array[[1,2],[3,4]])[1][2]",
    "(array[]::integer[])[:]",
    "array[array[1],array[2]]",
  ];
  const ddl =
    "create temporary table slices(" +
    cols +
    "," +
    expressions
      .map((expr, i) => {
        const result = inferExpression(expr, target, { columns });
        assert.equal(result.valid, true, expr);
        return (
          "c" +
          i +
          " " +
          result.type +
          " GENERATED ALWAYS AS (" +
          expr +
          ") STORED"
        );
      })
      .join(",") +
    ")";
  const query =
    "; insert into slices values(array[[1,2],[3,4]],1,2); select " +
    expressions.map((e) => "pg_typeof(" + e + ")").join(",") +
    " from slices; select * from slices;";
  const actual = await run(ddl + query);
  assert.equal(
    actual.split("\n")[0],
    expressions
      .map((expr) => inferExpression(expr, target, { columns }).type)
      .join("|"),
  );
  assert.equal(await run(generate(parse(ddl, target), target) + query), actual);
  for (const expr of ["a[true:]", "a[1:hi::text]", "j[:1]", "a[missing:hi]"]) {
    assert.equal(inferExpression(expr, target, { columns }).valid, false, expr);
    await assert.rejects(
      () =>
        run(
          "create temporary table slices(" +
            cols +
            ");select " +
            expr +
            " from slices;",
        ),
      /ERROR:/,
    );
  }
  console.log(
    image,
    "13 array result types and regenerated values, 4 invalid expressions matched",
  );
  for (const expr of [
    "array[]",
    "array[[],[1]]",
    "array[[[1]],[[1,2]]]",
    "array[[1],[1,2]]",
    "array['bad']::integer[]",
    "array[date '2024-01-01']::integer[]",
  ]) {
    await assert.rejects(() => run("select " + expr), /ERROR:/);
    assert.equal(inferExpression(expr, target).valid, false, expr);
  }
  for (const expr of [
    "(array[])::integer[]",
    "array[[],[]]::integer[]",
    "array[[1],[2]]::integer[]",
    "array[null,1]::integer[]",
  ])
    assert.equal(
      inferExpression(expr, target).type,
      await run("select pg_typeof(" + expr + ")"),
    );
  const { validateSchema } = await import("../dist/index.js");
  for (const definition of [
    "b int[] generated always as (array[[a],[a,a]]) stored",
    "b int[] default array[[1],[1,2]]",
    "check(array[[1],[1,2]] is not null)",
  ]) {
    const ddl = "create temporary table ragged(a int," + definition + ");";
    assert.equal(await run(ddl), "");
    await assert.rejects(
      () => run(ddl + "insert into ragged(a) values (1)"),
      /matching dimensions/,
    );
    const result = validateSchema(ddl, target);
    assert.equal(result.valid, null);
    assert.equal(result.diagnostics[0].code, "ARRAY_DIMENSION_MISMATCH");
  }
  console.log(
    image,
    "10 empty and ragged array probes, 3 deferred write failures matched",
  );
  const six = "array" + "[".repeat(6) + "1" + "]".repeat(6);
  const seven = "array" + "[".repeat(7) + "1" + "]".repeat(7);
  assert.equal(await run("select array_ndims(" + six + ")"), "6");
  await assert.rejects(() => run("select " + seven), /maximum allowed/);
  assert.equal(
    inferExpression(seven, target).diagnostics[0].code,
    "ARRAY_RANK_LIMIT",
  );
  const matrix =
    "create temporary table bounds(a int[],b int[],c int[] generated always as (array[a,b]) stored);";
  const dimensions = validateSchema(matrix, target);
  assert.equal(dimensions.valid, null);
  assert.equal(dimensions.diagnostics[0].code, "UNRESOLVED_ARRAY_DIMENSIONS");
  const write = (rows) =>
    run(matrix + "insert into bounds(a,b) values " + rows + " returning c;");
  assert.equal(await write("(array[1],array[2])"), "{{1},{2}}");
  assert.equal(await write("('{}','{}')"), "{}");
  for (const rows of [
    "(array[1],array[2,3])",
    "('[0:0]={1}',array[2])",
    "(NULL,array[2])",
    "('{}',array[2])",
  ])
    await assert.rejects(() => write(rows), /matching dimensions/);
  console.log(
    image,
    "2 array rank checks, 2 valid writes and 4 shape failures matched",
  );
} finally {
  await close();
}
