import { inlineOutput } from "../../../scripts/inline-output.mjs";
import { tsc } from "../../../scripts/tsc.mjs";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
  readdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const tmp = mkdtempSync(join(tmpdir(), "ddl-diff-consumer-"));
try {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.name, "sql-ddl-kit-diff");
  const core = JSON.parse(readFileSync("../core/package.json", "utf8"));
  assert.equal(pkg.dependencies[core.name], "^" + core.version);
  const files = ["../types", "../core", "."].map((dir) => {
    const [info] = Object.values(
      JSON.parse(
        execFileSync(
          "npm",
          [
            "pack",
            "--workspaces=false",
            "--json",
            "--ignore-scripts",
            "--pack-destination",
            tmp,
          ],
          { cwd: dir, encoding: "utf8" },
        ),
      ),
    );
    if (info.name === pkg.name)
      for (const { path } of info.files) {
        if (path.startsWith("dist/")) {
          const source = path
            .replace(/^dist\//, "src/")
            .replace(/\.(d\.ts|js)$/, ".ts");
          assert.ok(existsSync(source), `Stale output in package: ${path}`);
        }
        assert.doesNotMatch(path, /^dist\/(guard|writer|verify|sandbox)/);
        assert.match(
          path,
          /^(dist\/(?:risk\/)?[\w-]+\.(d\.ts|js)|package\.json|README\.md|LICENSE)$/,
        );
      }
    return "./" + info.filename;
  });
  writeFileSync(
    join(tmp, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  const run = (exe, args) =>
    execFileSync(exe, args, { cwd: tmp, stdio: "inherit" });
  run("npm", [
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    ...files,
  ]);
  writeFileSync(
    join(tmp, "check.ts"),
    `
 import {TableLocks,Algorithm,readRiskContext,assessImpact,type AssessedChange,RiskLevel,type RiskAssessment,type SchemaDiff,type MigrationPlan,type ImpactReport,type PreflightReport,runPreflight,planPreflight,planMigration,diffSchemas, type SchemaSnapshot} from "sql-ddl-kit-diff";
 const target={dialect:"postgresql",version:"19"} as const;
 const source:SchemaSnapshot={format:"sql-ddl-kit-diff/v1",...target,schema:"public",sql:"CREATE TABLE recs(id INT);"};
 const desired="CREATE TABLE recs(id INT,title TEXT);";
 const required="CREATE TABLE recs(id INT NOT NULL);";
 const changes:AssessedChange[]=planMigration(source,desired,target).changes;
 const added=changes[0]!;
 if(added.object!=="column" || added.kind!=="add" || added.after.dataType.name!=="text")throw Error("Missing column node");
 const risk:RiskAssessment=added.risk;
 const session=await readRiskContext(target,async()=>[{version:"19",setting:"UTC"}]);
 if(!session.options.timeZone || risk.table_locks!==TableLocks.READS_AND_WRITES_BLOCKED || risk.table_rewrite!==false || "algorithm" in risk)throw Error("Invalid profile");
 if("lock_mode" in risk)throw Error("Native lock leaked");
 // @ts-expect-error Native lock modes are internal
 risk.lock_mode;
 const level:RiskLevel=risk.level;
 if(!Object.values(RiskLevel).includes(level))throw Error("Missing risk");
 const impact:ImpactReport=await assessImpact(source,desired,target,{schema:"public",query:async()=>[]});
 if(impact.status!=="unknown")throw Error("Missing statistics must require review");
 const checks=planPreflight(source,required,target);
 const report:PreflightReport=await runPreflight(source,required,target,async()=>[{incompatible_rows:2n}]);
 if(!checks.checks.length||report.status!=="blocked"||report.checks[0]?.count!=="2")throw Error("Preflight failed");
 const mysqlReview:SchemaDiff=diffSchemas("CREATE TABLE t(v VARCHAR(30)) CHARSET=utf8mb4","CREATE TABLE t(v VARCHAR(30)) CHARSET=utf8mb3",{dialect:"mysql",version:"8.4"},{reviewOnly:true,ignoreColumnOrder:true,mysqlAlterIndexes:true});
 if(!mysqlReview.reviewOnly || mysqlReview.risk.level!=="critical")throw Error("Unsafe encoding preview lost review marker");
 const deployment:SchemaDiff=diffSchemas(source,source.sql+"CREATE INDEX by_id ON recs(id);",target);
 if(!deployment.sql.startsWith("CREATE INDEX ")||!deployment.rollbackSQL?.startsWith("DROP INDEX ")||deployment.sql.includes("CONCURRENTLY"))throw Error("Deployment failed");
 const plan:MigrationPlan=planMigration(source,desired,target);
 if("status" in plan||plan.identical || "warnings" in plan||!plan.changes[0]?.risk)throw Error("Invalid report");
 const result:SchemaDiff=diffSchemas(source,desired,target);
 if(result.identical||"warnings" in result.risk||!result.sql||result.risk.changes.length!==1||diffSchemas(source.sql+result.sql,desired,target).sql!=="")throw Error("Replay failed");
 `,
  );
  run(process.execPath, [
    tsc,
    "--module",
    "NodeNext",
    "--target",
    "ES2022",
    "--strict",
    "--noUncheckedIndexedAccess",
    "--exactOptionalPropertyTypes",
    "check.ts",
  ]);
  run(process.execPath, ["check.js"]);
  const landing = readFileSync(
    join(tmp, "node_modules", pkg.name, "README.md"),
    "utf8",
  );
  const guide = readFileSync("../../docs/schema-diff.md", "utf8");
  const readme = landing + "\n" + guide;
  const snippets = [...readme.matchAll(/^```js\n([\s\S]*?)^```$/gm)];
  assert.ok(snippets.length >= 23);
  let outputs = 0;
  for (const snippet of snippets) {
    const output = execFileSync(
      process.execPath,
      ["--input-type=module", "-"],
      { cwd: tmp, input: snippet[1], encoding: "utf8" },
    ).trim();
    if (snippet.index < landing.length)
      assert.ok(output, "README example needs visible output");
    if (!output) continue;
    const fenced = readme
      .slice(snippet.index + snippet[0].length)
      .match(/^\s*```(json|sql)\n([\s\S]*?)\n```/);
    const expected =
      inlineOutput(snippet[1]) ??
      (fenced && { lang: fenced[1], value: fenced[2] });
    assert.ok(expected, output);
    if (expected.lang === "json")
      assert.deepEqual(JSON.parse(output), JSON.parse(expected.value));
    else if (snippet.index < landing.length)
      assert.equal(output, expected.value);
    else assert.ok(output.endsWith(expected.value), output);
    outputs++;
  }
  assert.equal(outputs, 14);
  console.log(
    snippets.length,
    "README and guide examples loaded and",
    outputs,
    "outputs verified",
  );
  // Run the regression suite against the files installed from the local tarballs.
  const suite = join(tmp, "node_modules", pkg.name, "test");
  mkdirSync(suite);
  const cases = readdirSync("test").filter((f) => f.endsWith(".test.js"));
  for (const f of [
    ...cases,
    "sandbox.js",
    "expression-fixtures.js",
    "mysql-partition-cases.js",
    "seeded-pairs.js",
  ])
    copyFileSync(join("test", f), join(suite, f));
  run(process.execPath, [
    "--test",
    "--test-reporter=dot",
    ...cases.map((f) => join(suite, f)),
  ]);
  console.log("Offline tarballs, strict TypeScript and ESM consumer passed");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
