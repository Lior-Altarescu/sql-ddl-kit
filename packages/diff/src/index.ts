import { mysqlStatements, dimensions } from "./statements.js";
export { MigrationReviewError } from "./review-error.js";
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
