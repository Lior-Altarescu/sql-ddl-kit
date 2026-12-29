import { mysqlStatements, dimensions } from "./statements.js";
import { MigrationReviewError } from "./review-error.js";
export { MigrationReviewError };
import { checkMysqlFeatures, withoutSeedRows } from "./input-guards.js";
import { mysqlRoutineDiff, prepareMysqlRoutine } from "./mysql-routine.js";
import { pgObjectDiff, preparePg } from "./pg-objects.js";
import {
  buildSchema,
  DDLKit,
  type SchemaObject,
  type DatabaseConfig,
} from "sql-ddl-kit";
import type { SchemaInput } from "./analysis.js";
import { planDeployment, type DeploymentOptions } from "./deployment.js";

export {
  Algorithm,
  RiskLevel,
  TableLocks,
  assessImpact,
  assessRisk,
  columnOrderQuery,
  compareTables,
  inspectMysqlProgress,
  introspectSchema,
  planMigration,
  planPreflight,
  readRiskContext,
  readSnapshot,
  runPreflight,
  suggestRenames,
} from "./analysis.js";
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
} from "./analysis.js";

/** One offline result. SQL may be destructive. Changes describe logical operations, not statement positions. */
export function diffSchemas(
  source: SchemaInput,
  desired: SchemaInput,
  config: DatabaseConfig,
  options: DeploymentOptions = {},
): ReturnType<typeof compareInputs> & {
  statements?: ReturnType<typeof mysqlStatements>;
  risk: Partial<ReturnType<typeof dimensions>>;
} {
  return compareInputs(source, desired, config, options);
}

function compareInputs(
  source: SchemaInput,
  desired: SchemaInput,
  config: DatabaseConfig,
  options: DeploymentOptions,
) {
  // Never silently discard a legacy caller's execution constraints.
  for (const key of ["online", "mysqlAlgorithm", "mysqlLock"]) {
    if (Object.hasOwn(options, key))
      throw new TypeError(
        `Removed diff option "${key}". Review standard DDL and risk instead.`,
      );
  }
  if (options.ignoreSourceInserts) {
    if (config.dialect !== "postgresql" || typeof source !== "string")
      throw Error("Seed filtering requires PostgreSQL source SQL");
    const model = getPrepared(source, options);
    source = model
      ? (withoutSeeds.get(model) ?? source)
      : withoutSeedRows(source, config);
    if (model) registerPrepared(source, model, options);
  }
  if (config.dialect === "mysql")
    for (const input of [source, desired])
      if (typeof input === "string") checkMysqlFeatures(input, config);
  const review =
    options.reviewOnly === true ? { reviewOnly: true as const } : {};
  const routine = mysqlRoutineDiff(source, desired, config, options);
  if (routine) return { ...routine, ...review };
  const pg = pgObjectDiff(source, desired, config, options);
  if (pg) return { ...pg, ...review };
  const plan = planDeployment(source, desired, config, options);
  const reviewOnly = options.reviewOnly === true;
  const statements =
    options.structuredStatements && config.dialect === "mysql"
      ? mysqlStatements(
          source,
          plan.forwardSQL,
          plan.changes,
          config,
          reviewOnly,
          options.referenceSchema,
        )
      : undefined;
  return {
    ...review,
    identical: plan.changes.length === 0,
    sql: plan.forwardSQL,
    ...(statements && { statements }),
    risk: {
      level: plan.summary.risk,
      ...(statements &&
        dimensions(
          statements.map((s) => s.risk),
          reviewOnly,
        )),
      changes: plan.changes.map(({ before, after, risk, ...identity }) => ({
        ...identity,
        ...risk,
      })),
    },
    rollbackSQL: plan.rollbackSQL,
    ...(plan.rollbackReason ? { rollbackReason: plan.rollbackReason } : {}),
  };
}
export type SchemaDiff = ReturnType<typeof diffSchemas>;

import type { DDLKitPlugin, Schema } from "sql-ddl-kit";
import {
  automaticOptions,
  getPrepared,
  prepare,
  registerPrepared,
} from "./prepared.js";
const withoutSeeds = new WeakMap<Schema, string>();
export const diff: DDLKitPlugin<{
  diff(
    source: SchemaInput | Schema,
    desired: SchemaInput | Schema,
    options?: DeploymentOptions,
  ): SchemaDiff;
}> = {
  name: "diff",
  prepareSchema(sql, config) {
    if (config.dialect === "mysql") {
      checkMysqlFeatures(sql, config);
      const item = prepareMysqlRoutine(sql, config);
      if (!item) return;
      item.schema.objects = item.objects;
      return item.schema;
    }
    const seeds: SchemaObject[] = [];
    const ddl = /\binsert\b/i.test(sql)
      ? withoutSeedRows(sql, config, seeds)
      : sql;
    const item = preparePg(ddl, config);
    if (!item && !seeds.length) return;
    const schema = item?.schema ?? buildSchema(ddl, config);
    const objects = [...(item?.objects ?? []), ...seeds];
    if (objects.length) schema.objects = objects;
    if (seeds.length) withoutSeeds.set(schema, ddl);
    return schema;
  },
  install(context) {
    return {
      diff(source, desired, options = {}) {
        const local = { ...options };
        const models = new Map<string, Schema>();
        function input(value: SchemaInput | Schema, sourceSide = false) {
          // Pass invalid JavaScript inputs to the same snapshot validator as diffSchemas.
          if (
            typeof value !== "object" ||
            value === null ||
            !("getTable" in value)
          )
            return value;
          const sql = context.source(value);
          if (
            withoutSeeds.has(value) &&
            (!sourceSide || !local.ignoreSourceInserts)
          )
            throw Error(
              "Literal INSERTs require ignoreSourceInserts on the source side only",
            );
          models.set(sql, value);
          return sql;
        }
        const before = input(source, true),
          after = input(desired);
        prepare(local, models);
        return diffSchemas(before, after, context.config, local);
      },
    };
  },
};

/** Compare two SQL inputs with one pinned database configuration.
 * SchemaDiff in type position remains the legacy result type. */
export const SchemaDiff: new (config: DatabaseConfig) => {
  compare(currentSQL: string, desiredSQL: string): SchemaDiff;
} = class SchemaDiff {
  readonly #config;
  constructor(config: DatabaseConfig) {
    this.#config = new DDLKit(config).config;
  }
  compare(currentSQL: string, desiredSQL: string) {
    if (
      arguments.length !== 2 ||
      typeof currentSQL !== "string" ||
      typeof desiredSQL !== "string"
    )
      throw new TypeError("compare expects exactly two SQL strings");
    return diffSchemas(
      currentSQL,
      desiredSQL,
      this.#config,
      automaticOptions(),
    );
  }
};

export {
  introspectMysqlCatalog,
  readMysqlContext,
  planMysqlPrograms,
  type MysqlProgram,
  type MysqlCatalog,
} from "./mysql-programs.js";

import { planMysqlPrograms, type MysqlCatalog } from "./mysql-programs.js";
import type { MysqlTarget } from "sql-ddl-kit";

/** Separate review steps for trusted catalogs. A stored program can refer
 * to other tables or use dynamic SQL, so dependency review is conservative. */
export function reviewMysqlCatalog(
  current: MysqlCatalog,
  desired: MysqlCatalog,
  target: MysqlTarget,
  options: DeploymentOptions & { dropMissing?: boolean } = {},
) {
  if (current.snapshot.schema !== desired.snapshot.schema)
    throw new Error("MySQL catalog schemas must match");
  const programs = planMysqlPrograms(
    current.programs,
    desired.programs,
    options,
  );
  const tables = diffSchemas(current.snapshot, desired.snapshot, target, {
    ...options,
    reviewOnly: true,
    structuredStatements: true,
  });
  // MySQL drops triggers with their table, even if the program plan
  // otherwise preserves omitted definitions.
  for (const change of tables.risk.changes) {
    if (
      change.object === "table" &&
      change.kind === "drop" &&
      options.dropMissing !== true &&
      current.programs.some((p) => p.trigger?.table === change.table[0])
    )
      throw new MigrationReviewError(
        "Dropping a MySQL table with unmanaged triggers",
        change.table[0],
      );
  }
  const dependencies = tables.identical
    ? []
    : current.programs.map((p) => ({
        kind: p.kind,
        name: p.name,
        table: p.trigger?.table,
      }));
  return {
    reviewOnly: true as const,
    identical: tables.identical && programs.identical,
    programs,
    tables,
    dependencies,
  };
}

export {
  introspectPostgresCatalog,
  type PostgresCatalog,
  type PostgresCatalogObject,
} from "./pg-catalog.js";
import {
  postgresChanges,
  type PgTarget,
  type PostgresCatalog,
} from "./pg-catalog.js";

/** Compare two trusted, same-schema captures without scheduling privileged DDL. */
export function reviewPostgresCatalog(
  current: PostgresCatalog,
  desired: PostgresCatalog,
  target: PgTarget,
  options: DeploymentOptions = {},
) {
  const changes = postgresChanges(current, desired);
  const tables = diffSchemas(current.snapshot, desired.snapshot, target, {
    ...options,
    reviewOnly: true,
  });
  return {
    reviewOnly: true as const,
    identical: tables.identical && !changes.length,
    tables,
    changes,
  };
}
