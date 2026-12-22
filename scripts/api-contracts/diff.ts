import { DDLKit } from "sql-ddl-kit";
import { diff, diffSchemas, SchemaDiff } from "sql-ddl-kit-diff";

const kit = new DDLKit({ dialect: "postgresql", version: "18" }).use(diff);
const sql = "CREATE TABLE docs(id INT PRIMARY KEY)";
const desired = "CREATE TABLE docs(id INT PRIMARY KEY, title TEXT)";
const model = kit.buildSchema(sql);
const result: SchemaDiff = kit.diff(model, desired);
const expected: SchemaDiff = diffSchemas(sql, desired, kit.config);
const client: InstanceType<typeof SchemaDiff> = new SchemaDiff(kit.config);
const standalone: SchemaDiff = client.compare(sql, desired);
if (JSON.stringify(standalone) !== JSON.stringify(result))
  throw Error("Diff class mismatch");
const rollback: string | null = result.rollbackSQL;
if (
  result.identical ||
  result.risk.changes[0]?.table_locks !== "reads_and_writes_blocked" ||
  "lock_mode" in result.risk.changes[0] ||
  !result.sql.includes("ALTER TABLE") ||
  result.sql !== expected.sql ||
  result.risk.level !== expected.risk.level ||
  rollback !== expected.rollbackSQL ||
  !kit.diff(model, model).identical ||
  "jsonSchema" in kit
)
  throw Error("Isolated diff failed");

function invalidCalls() {
  // @ts-expect-error The comparator only accepts two SQL inputs.
  client.compare(sql, desired, { renames: [] });
  // @ts-expect-error An unversioned SQL object is not a catalog snapshot.
  kit.diff({ sql }, desired);
  // @ts-expect-error Callers cannot depend on private change definitions.
  standalone.risk.changes[0]!.before;
  // @ts-expect-error comparison uses SQL strings
  client.compare(model, desired);
  // @ts-expect-error engine/version mismatch
  new SchemaDiff({ dialect: "mysql", version: "18" });
  // @ts-expect-error Only the portable lock impact is public
  result.risk.changes[0]!.lock_mode;
  // @ts-expect-error index builds use database defaults
  kit.diff(model, desired, { online: true });
  // @ts-expect-error algorithm belongs to risk output
  kit.diff(model, desired, { mysqlAlgorithm: "INSTANT" });
  // @ts-expect-error lock requirements cannot be forced
  diffSchemas(sql, desired, kit.config, { mysqlLock: "NONE" });
  // @ts-expect-error JSON Schema is absent
  kit.jsonSchema(model);
  // @ts-expect-error configuration belongs to the kit
  kit.diff(model, desired, { dialect: "mysql" });
}

// Keep the standalone planner's public types importable alongside the plugin.
export type {
  AssessedChange,
  CatalogQuery,
  Change,
  DeploymentOptions,
  DiffOptions,
  ImpactOptions,
  ImpactReport,
  MigrationPlan,
  MysqlProgress,
  ObjectKind,
  PreflightCheck,
  PreflightReport,
  Rename,
  RenameSuggestion,
  RiskAssessment,
  RiskContext,
  SchemaInput,
  SchemaSnapshot,
  TableImpact,
} from "sql-ddl-kit-diff";

const migration = diffSchemas(
  sql,
  desired,
  { dialect: "mysql", version: "8.4" },
  {
    structuredStatements: true,
    combineCompatibleAlters: true,
  },
);
if (
  migration.risk.dataLoss !== false ||
  migration.statements?.[0]?.command !== "ALTER"
)
  throw Error("Missing statement-level MySQL assessment");
