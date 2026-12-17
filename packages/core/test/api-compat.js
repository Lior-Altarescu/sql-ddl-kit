import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as api from "sql-ddl-kit";

const here = dirname(fileURLToPath(import.meta.url));
const baseline = join(here, "api-compat-baseline");
const previous = join(baseline, "index.d.ts");
const fixtures = join(here, "api-compat-negative.ts");
const runtime = join(baseline, "runtime.json");
const options = {
  module: ts.ModuleKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noEmit: true,
};
const current = ts.resolveModuleName(
  "sql-ddl-kit",
  fixtures,
  options,
  ts.sys,
).resolvedModule?.resolvedFileName;
assert(current, "No declarations found at the package root");
assert(
  process.argv.length === 2 ||
    (process.argv.length === 3 && process.argv[2] === "--snapshot"),
  "Usage: node test/api-compat.js [--snapshot]",
);
const snapshot = process.argv[2] === "--snapshot";
const program = ts.createProgram(
  snapshot ? [current] : [previous, current, fixtures],
  options,
);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length)
  throw Error(
    ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: (x) => x,
      getCurrentDirectory: process.cwd,
      getNewLine: () => "\n",
    }),
  );
const checker = program.getTypeChecker();

function surface(path) {
  const file = program.getSourceFile(path);
  const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(file));
  const result = new Map();
  for (const symbol of symbols) {
    const s =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    if (
      s.flags & ts.SymbolFlags.Value &&
      !symbol.declarations?.some(ts.isTypeOnlyExportDeclaration)
    )
      result.set(
        "value " + symbol.name,
        checker.getTypeOfSymbolAtLocation(s, file),
      );
    if (s.flags & ts.SymbolFlags.Type)
      result.set("type " + symbol.name, checker.getDeclaredTypeOfSymbol(s));
  }
  return result;
}

function checkTypes(old, candidate) {
  for (const [name, before] of old) {
    const after = candidate.get(name);
    assert(after, "Removed " + name);
    assert(!(after.flags & ts.TypeFlags.Any), "Untyped " + name);
    assert(checker.isTypeAssignableTo(after, before), "Incompatible " + name);
    if (name.startsWith("type ")) {
      assert(
        checker.isTypeAssignableTo(before, after),
        "Old values no longer accepted by " + name,
      );
      // Assignability alone allows deletion of an optional property.
      const fields = new Set(
        checker.getPropertiesOfType(after).map((p) => p.name),
      );
      for (const field of checker.getPropertiesOfType(before))
        assert(fields.has(field.name), "Removed " + name + "." + field.name);
    }
  }
}

function behavior(lib, dialect) {
  const target = { dialect };
  const fields =
    dialect === "mysql"
      ? "data json, label varchar(80) generated always as (lower(data ->> '$.name')) virtual"
      : "data jsonb, label text generated always as (lower(data ->> 'name')) stored";
  const sql =
    "CREATE TABLE docs(id int primary key, " +
    fields +
    ");CREATE INDEX idx ON docs(label);";
  const ast = lib.parse(sql, target);
  const replay = lib.generate(ast, target);
  const graph = lib.buildSchema(replay, target).dependencyGraph;
  const { valid, complete } = lib.validateSchema(replay, target);
  let position;
  assert.throws(
    () => lib.parse("create table t (", target),
    (e) => {
      position = e.position;
      return e instanceof lib.SqlSyntaxError;
    },
  );
  return {
    statements: ast.map((s) => s.kind),
    valid,
    complete,
    position,
    dependents: graph
      .dependentsOf(graph.column("docs", "data").id)
      .map((n) => [n.kind, n.name]),
    path: lib.parseJsonPath("$.a[0]", target).segments,
  };
}
function checkRuntime(old, lib) {
  for (const [key, kind] of Object.entries(old.exports))
    assert.equal(typeof lib[key], kind, "Incompatible runtime export " + key);
  for (const [dialect, expected] of Object.entries(old.behavior))
    assert.deepEqual(
      behavior(lib, dialect),
      expected,
      dialect + " changed runtime behavior",
    );
}

if (snapshot) {
  const version = JSON.parse(
    readFileSync(join(here, "../package.json"), "utf8"),
  ).version;
  const contract = {
    version,
    exports: Object.fromEntries(
      Object.keys(api).map((key) => [key, typeof api[key]]),
    ),
    behavior: {
      mysql: behavior(api, "mysql"),
      postgresql: behavior(api, "postgresql"),
    },
  };
  const files = program
    .getSourceFiles()
    .filter((f) => !program.isSourceFileDefaultLibrary(f));
  const dir = dirname(current);
  for (const f of files)
    assert(
      f.isDeclarationFile &&
        !relative(dir, resolve(f.fileName)).startsWith(".."),
      "External declaration " + f.fileName,
    );
  rmSync(baseline, { recursive: true, force: true });
  for (const f of files) {
    const dest = join(baseline, relative(dir, resolve(f.fileName)));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(f.fileName, dest);
  }
  writeFileSync(runtime, JSON.stringify(contract, null, 2) + "\n");
  console.log("Saved compatibility baseline", version);
} else {
  const old = surface(previous),
    candidate = surface(current),
    tests = surface(fixtures);
  const contract = JSON.parse(readFileSync(runtime, "utf8"));
  checkTypes(old, candidate);
  checkRuntime(contract, api);
  const missing = new Map(candidate);
  missing.delete("type Domain");
  assert.throws(() => checkTypes(old, missing), /Removed type Domain/);
  const mutate = (key, fixture) =>
    checkTypes(old, new Map(candidate).set(key, tests.get(fixture)));
  assert.throws(
    () => mutate("value parse", "value mysqlOnly"),
    /Incompatible value parse/,
  );
  assert.throws(
    () => mutate("type InferenceOptions", "type MissingOption"),
    /Removed type InferenceOptions.destination/,
  );
  assert.throws(
    () => mutate("type ValidationResult", "type OptionalResult"),
    /Incompatible type ValidationResult/,
  );
  mutate("type InferenceOptions", "type AddedOption");
  assert.throws(
    () => checkRuntime(contract, { ...api, parse: undefined }),
    /Incompatible runtime export parse/,
  );
  assert.throws(
    () =>
      checkRuntime(contract, {
        ...api,
        validateSchema: () => ({ valid: false }),
      }),
    /changed runtime behavior/,
  );
  console.log(
    "Compatible with",
    contract.version,
    "across",
    old.size,
    "TypeScript contracts and",
    Object.keys(contract.exports).length,
    "runtime exports. Negative controls passed.",
  );
}
