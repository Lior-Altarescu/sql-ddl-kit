import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/sync";
import { createFileSystemLayer } from "typescript/fs";
import { isTypeOnlyExportDeclaration } from "typescript/ast";
import * as api from "sql-ddl-kit";

const here = dirname(fileURLToPath(import.meta.url));
const legacy = join(here, "api-compat-baseline");
const baseline = join(here, "api-compat-v0.2");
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
const current = resolve(
  here,
  "..",
  JSON.parse(readFileSync(join(here, "../package.json"), "utf8")).types,
);
assert(
  process.argv.length === 2 ||
    (process.argv.length === 3 && process.argv[2] === "--snapshot"),
  "Usage: node test/api-compat.js [--snapshot]",
);
const snapshot = process.argv[2] === "--snapshot";
// Separate declarations of the same class have different private brands.
// Compare the public surface while retaining constructor and member signatures.
function projectDeclaration(file) {
  const text = readFileSync(file, "utf8");
  // 0.3 also widens AlterAction. Declare the expected new branch independently
  // so a drift in its shape fails the bidirectional compatibility checks.
  if (file.endsWith("ast.d.ts")) {
    const marker = "export type AlterAction = Span & (";
    assert(text.includes(marker));
    return text.replace(
      marker,
      marker +
        '{ kind: "AlterIndexVisibility"; name: string; invisible: boolean } | { kind: "SetExpression"; name: string; expression: string; tree: Expression } | ',
    );
  }
  // Subquery is an intentional new output variant. Existing AST consumers
  // with exhaustive switches need a new branch. Compare the historical
  // variants unchanged, adding only that named variant to the two mirrors.
  if (
    [legacy, baseline].some(
      (dir) => file === join(dir, "parser/expression.d.ts"),
    )
  ) {
    assert(text.includes("export type Expression = Span & {"));
    return text.replace(
      "export type Expression = Span & {",
      'export type Expression = import("sql-ddl-kit-types").Subquery | Span & {',
    );
  }
  // Older releases derive their Target unions from this internal version tuple. Reflect
  // only the new accepted input in memory, leaving the frozen fixture intact
  // and retaining both assignability checks on all pre-existing versions.
  if (
    [baseline, legacy].some((dir) => file === join(dir, "dialects/index.d.ts"))
  )
    return text.replace(
      'versions: readonly ["9.7", "26.7", "26.10"]',
      'versions: readonly ["8.4", "9.7", "26.7", "26.10"]',
    );
  return file.endsWith("kit.d.ts")
    ? text?.replace(/^\s*#private;$/gm, "")
    : text;
}
// Apply the contract adjustments in memory. Keep historical files immutable.
const overlay = [join(dirname(current), "kit.d.ts")];
if (!snapshot) {
  for (const dir of [legacy, baseline]) {
    for (const file of [
      "ast.d.ts",
      "parser/expression.d.ts",
      "dialects/index.d.ts",
    ])
      overlay.push(join(dir, file));
  }
}
const compiler = new ts.API();
try {
  audit(compiler);
} finally {
  compiler.close();
}

function audit(compiler) {
  const session = compiler.createSnapshot({
    fileSystem: createFileSystemLayer(
      overlay.map((file) => [file, projectDeclaration(file)]),
    ),
    createPrograms: [
      {
        rootFiles: snapshot
          ? [current]
          : [previous, current, fixtures, join(legacy, "index.d.ts")],
        compilerOptions: options,
      },
    ],
  });
  const [{ program, checker }] = session.getProjects();
  const diagnostics = [
    ...program.getProgramDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getBindDiagnostics(),
    ...program.getSemanticDiagnostics(),
  ];
  if (diagnostics.length)
    throw Error(ts.formatDiagnostics(diagnostics, program));
  const declarations = new Map();
  function surface(path) {
    const file = program.getSourceFile(path);
    const symbols = checker.getExportsOfModule(
      checker.getSymbolAtLocation(file),
    );
    const result = new Map();
    for (const symbol of symbols) {
      const s =
        symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      if (
        s.flags & ts.SymbolFlags.Value &&
        !symbol.declarations.some((d) =>
          isTypeOnlyExportDeclaration(d.resolve()),
        )
      )
        result.set(
          "value " + symbol.name,
          checker.getTypeOfSymbolAtLocation(s, file),
        );
      if (s.flags & ts.SymbolFlags.Type) {
        const type = checker.getDeclaredTypeOfSymbol(s);
        if (symbol.name === "DDLKitPlugin")
          declarations.set(
            type,
            s.declarations.map((d) => d.resolve().getText()),
          );
        result.set("type " + symbol.name, type);
      }
    }
    return result;
  }

  function checkTypes(old, candidate) {
    for (const [name, before] of old) {
      const after = candidate.get(name);
      assert(after, "Removed " + name);
      assert(!(after.flags & ts.TypeFlags.Any), "Untyped " + name);
      // Unbound type parameters from different source files have distinct
      // identities. Require an exact generic declaration and separately check
      // PluginContext, which is itself part of the public surface.
      if (name === "type DDLKitPlugin") {
        assert(declarations.get(before)?.length, "Missing plugin declarations");
        assert.deepEqual(
          declarations.get(after),
          declarations.get(before),
          "Changed " + name,
        );
        continue;
      }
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
      .getSourceFileNames()
      .map((name) => program.getSourceFile(name))
      .filter((f) => !program.isSourceFileDefaultLibrary(f));
    const dir = dirname(current);
    const shared = resolve(here, "../../types");
    const location = (file) =>
      relative(shared, file).startsWith("..")
        ? relative(dir, file)
        : join("contracts", relative(shared, file));
    for (const f of files)
      assert(
        f.isDeclarationFile && !location(resolve(f.fileName)).startsWith(".."),
        "External declaration " + f.fileName,
      );
    rmSync(baseline, { recursive: true, force: true });
    for (const f of files) {
      const dest = join(baseline, location(resolve(f.fileName)));
      mkdirSync(dirname(dest), { recursive: true });
      // Pin shared contracts inside the snapshot so later workspace edits cannot change the baseline.
      const path = relative(
        dirname(dest),
        join(baseline, "contracts", "index.js"),
      ).replaceAll("\\", "/");
      writeFileSync(
        dest,
        f.text.replaceAll('"sql-ddl-kit-types"', JSON.stringify("./" + path)),
      );
    }
    writeFileSync(runtime, JSON.stringify(contract, null, 2) + "\n");
    console.log("Saved compatibility baseline", version);
  } else {
    const old = surface(previous),
      candidate = surface(current),
      tests = surface(fixtures);
    const contract = JSON.parse(readFileSync(runtime, "utf8"));
    // Retain the 0.1 contract and audit the exact breaking surface separately
    // from the strict 0.2 comparison. Exhaustive AST handlers require updates.
    const prior = surface(join(legacy, "index.d.ts"));
    const widened = [];
    for (const [name, type] of prior) {
      const next = candidate.get(name);
      if (next && !checker.isTypeAssignableTo(next, type)) {
        assert(
          checker.isTypeAssignableTo(type, next),
          "Lost 0.1 inputs for " + name,
        );
        widened.push(name);
      }
    }
    assert.deepEqual(widened.sort(), [
      "type AlterAction",
      "type AlterTable",
      "type Statement",
      "value parse",
    ]);
    checkTypes(
      new Map([...prior].filter(([name]) => !widened.includes(name))),
      candidate,
    );
    checkRuntime(
      JSON.parse(readFileSync(join(legacy, "runtime.json"), "utf8")),
      api,
    );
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
      "Added Subquery, SetExpression and AlterIndexVisibility. Remaining contracts checked against",
      contract.version,
      "across",
      old.size,
      "TypeScript contracts and",
      Object.keys(contract.exports).length,
      "runtime exports. Negative controls passed.",
    );
  }
}
