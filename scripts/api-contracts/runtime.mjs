import assert from "node:assert/strict";
const [folder] = process.argv.slice(2);
const packages = {
  types: "sql-ddl-kit-types",
  core: "sql-ddl-kit",
  diff: "sql-ddl-kit-diff",
  "json-schema": "sql-ddl-kit-json-schema",
};
const shapes = {
  core: {
    function:
      "DDLKit SqlSyntaxError buildSchema checkDomainValue discoverPostgresCatalog generate getCollations getExtensionTypes getFunctions inferExpression parse parseExpression parseJsonPath postgresTarget resolveJsonPath tokenize validateSchema".split(
        " ",
      ),
    string: ["postgresCatalogSQL"],
  },
  diff: {
    object: ["Algorithm", "RiskLevel", "TableLocks", "diff"],
    function:
      "MigrationReviewError SchemaDiff assessImpact assessRisk columnOrderQuery compareTables diffSchemas inspectMysqlProgress introspectSchema planMigration planPreflight readRiskContext readSnapshot runPreflight suggestRenames".split(
        " ",
      ),
  },
  "json-schema": {
    object: ["jsonSchema"],
    function: ["JSONSchemaGenerator", "fromSchema", "generateJsonSchema"],
  },
};
for (const [key, name] of Object.entries(packages)) {
  if (key === "types") {
    await assert.rejects(import(name), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
  } else if (key === folder || (key === "core" && folder !== "types")) {
    const api = await import(name);
    for (const [type, names] of Object.entries(shapes[key]))
      for (const entry of names)
        assert.equal(typeof api[entry], type, name + "." + entry);
    await assert.rejects(import(name + "/dist/index.js"), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
  } else {
    await assert.rejects(import(name), { code: "ERR_MODULE_NOT_FOUND" });
  }
}
