import { MigrationReviewError } from "./review-error.js";
import { combineColumnChanges, reviewReason, type Moves } from "./automatic.js";
import { isAutomatic, inputModel } from "./prepared.js";
import { resolveKeys } from "./pg-unnamed.js";
import { planObjects, comparisonBase } from "./objects.js";
import { renderChanges, optimizeMysqlColumns } from "./render.js";
import { snapshotDDL, type SchemaSnapshot } from "./introspect.js";
import {
  buildSchema,
  generate,
  validateSchema,
  type CreateTable,
  tokenize,
  type Schema,
  type Target,
  type Column,
  type CreateIndex,
  type Constraint,
} from "sql-ddl-kit";

import {
  normalizeSchema,
  charsetDefaults,
  mysqlDesiredOptions,
} from "./normalize.js";
import { compareStructure, orderChanges } from "./structure.js";
import { planRenames, suggestRenames, type Rename } from "./safety.js";
export {
  introspectSchema,
  readSnapshot,
  type SchemaSnapshot,
  type CatalogQuery,
} from "./introspect.js";
export type SchemaInput = string | SchemaSnapshot;
export function ddl(
  input: SchemaInput,
  target: Target,
  referenceSchema?: SchemaInput,
) {
  if (typeof input === "string") return input;
  const references =
    referenceSchema === undefined
      ? undefined
      : buildSchema(
          typeof referenceSchema === "string"
            ? referenceSchema
            : snapshotDDL(referenceSchema, target),
          target,
        );
  return snapshotDDL(input, target, references);
}
export type ObjectKind =
  | "namespace"
  | "extension"
  | "enum"
  | "domain"
  | "sequence"
  | "view"
  | "table"
  | "column"
  | "index"
  | "constraint"
  | "option"
  | "partition"
  | "columnOrder";
export interface Change {
  kind: "add" | "drop" | "alter" | "rename";
  previousName?: string[];
  changes?: ("rename" | "type" | "position" | "attributes")[];
  object: ObjectKind;
  table: string[];
  name?: string[];
  before?: unknown;
  after?: unknown;
}

export {
  suggestRenames,
  type Rename,
  type RenameSuggestion,
} from "./safety.js";

import { assessChanges, summarize } from "./risk/index.js";
import type { RiskAssessment } from "./risk/types.js";
export { assessRisk } from "./risk/index.js";
export { readRiskContext } from "./risk/session.js";
export { Algorithm, RiskLevel, TableLocks } from "./risk/types.js";
export type { RiskAssessment, RiskContext } from "./risk/types.js";
export interface DiffOptions {
  /** Parent definitions used only for resolving external foreign keys. */
  referenceSchema?: SchemaInput;
  /** Verified MySQL defaults for options omitted from raw desired DDL. */
  mysqlTableDefaults?: {
    engine?: string;
    charset?: string;
    collation?: string;
  };
  /** Verified per-charset defaults for explicit MySQL character sets. */
  mysqlCharsetDefaultCollations?: Readonly<Record<string, string>>;
  /** Existing table counter policy. Omission normally preserves the next id. */
  mysqlAutoIncrement?: "ignore" | "increaseOnly" | "requireReview";
  /** How to interpret table options omitted from raw MySQL DDL. */
  mysqlOmittedTableOptions?: "preserve" | "resetToDefaults" | "requireReview";
  /** Compare columns by name without planning physical moves. */
  ignoreColumnOrder?: boolean;
  /** Use ALTER TABLE for MySQL secondary index additions and drops. */
  mysqlAlterIndexes?: boolean;
  /** Group compatible adjacent MySQL ALTER TABLE operations by default. Set false to opt out. */
  combineCompatibleAlters?: boolean;
  /** Include MySQL table statement details and independent risk dimensions. */
  structuredStatements?: boolean;
  /** Allow review SQL for supported MySQL encoding conversions. Never execute automatically. */
  reviewOnly?: boolean;
  /** PostgreSQL session time zone used for conversion estimates. */
  timeZone?: string;
  /** Interpret PostgreSQL BIGINT values as UTC epoch time when converting to TIMESTAMP. */
  epochUnit?: "seconds" | "milliseconds";
  renames?: readonly Rename[];
}

// Structural snapshots omit source spans and parser-only attributes.
type Definition<T> = T extends readonly (infer U)[]
  ? Definition<U>[]
  : T extends object
    ? {
        [
          K in keyof T as K extends
            "start" | "end" | "ifNotExists" | "inline" | "quoted"
            ? never
            : K extends "expression"
              ? "tree" extends keyof T
                ? never
                : K
              : K
        ]: Definition<T[K]>;
      }
    : T;
type Delta<T> =
  | { kind: "add"; before?: never; after: T }
  | { kind: "drop"; before: T; after?: never }
  | { kind: "alter"; before: T; after: T };
type Nodes =
  | ({ object: "column"; name: string[] } & (
      Delta<Definition<Column>> | { kind: "rename"; previousName: string[] }
    ))
  | ({ object: "index" } & Delta<Definition<CreateIndex>>)
  | ({ object: "constraint" } & Delta<Definition<Constraint>>)
  | { object: Exclude<ObjectKind, "column" | "index" | "constraint"> };
export type AssessedChange = Change & Nodes & { risk: RiskAssessment };
export function compareTables(
  before: Schema,
  after: Schema,
  target?: Target,
): AssessedChange[] {
  return assessChanges(tableDiff(before, after, target), before, target);
}
function tableDiff(
  before: Schema,
  after: Schema,
  target?: Target,
  defaults?: Map<string, string>,
  pgCatalog = false,
): Change[] {
  const a = target ? normalizeSchema(before, target, defaults) : before;
  const b = target ? normalizeSchema(after, target, defaults) : after;
  return orderChanges(compareStructure(a, b, target, pgCatalog), a, b, target);
}

function analyze(
  beforeSql: SchemaInput,
  afterSql: SchemaInput,
  target: Target,
  options: DiffOptions,
  sourceSnapshot = typeof beforeSql !== "string",
) {
  for (const key of [
    "ignoreColumnOrder",
    "reviewOnly",
    "mysqlAlterIndexes",
    "combineCompatibleAlters",
    "structuredStatements",
  ] as const) {
    if (options[key] !== undefined && typeof options[key] !== "boolean")
      throw new TypeError(key + " must be boolean");
  }
  const pgCatalog =
    sourceSnapshot &&
    target.dialect === "postgresql" &&
    typeof afterSql === "string";
  const rawMysql = target.dialect === "mysql" && typeof afterSql === "string";
  const defaults = charsetDefaults(
    target.dialect === "mysql"
      ? options.mysqlCharsetDefaultCollations
      : undefined,
  );
  beforeSql = ddl(beforeSql, target, options.referenceSchema);
  afterSql = ddl(afterSql, target, options.referenceSchema);
  const source = inputModel(beforeSql, target, options),
    requested = inputModel(afterSql, target, options);
  // PostgreSQL rejects virtual generated columns anywhere in an index,
  // including expression arguments and partial-index predicates.
  if (target.dialect === "postgresql") {
    const graph = requested.dependencyGraph;
    for (const table of requested.tables) {
      for (const column of table.columns) {
        if (
          !column.constraints.some(
            (c) => c.kind === "Generated" && c.storage !== "stored",
          )
        )
          continue;
        const node = graph.column(table.name, column.name)!;
        if (
          graph
            .dependentsOf(node.id)
            .some(
              (d) =>
                d.kind === "Index" ||
                d.kind === "PrimaryKey" ||
                d.kind === "Unique",
            )
        )
          throw new Error(
            "PostgreSQL cannot index virtual generated column " + column.name,
          );
      }
    }
  }
  const prefix = planRenames(source, requested, target, options.renames ?? []);
  const before = prefix.sql
    ? buildSchema(beforeSql + "\n;\n" + prefix.sql, target)
    : source;
  const after = rawMysql
    ? mysqlDesiredOptions(before, requested, options, defaults)
    : requested;
  const objects = planObjects(before, after, target, beforeSql, afterSql);
  const tableChanges = tableDiff(
    comparisonBase(before, after),
    after,
    target,
    defaults,
    pgCatalog,
  ).filter((c) => {
    // SHOW CREATE omits a reset. An omitted option in partial source SQL
    // does not prove that an explicit reset request has been satisfied.
    if (
      target.dialect === "mysql" &&
      c.object === "option" &&
      c.name?.[0] === "KEY_BLOCK_SIZE"
    ) {
      if (c.kind === "drop" && c.before === "0") return false;
      if (sourceSnapshot && c.kind === "add" && c.after === "0") return false;
    }
    return !options.ignoreColumnOrder || c.object !== "columnOrder";
  });
  const changes = [
    ...objects.beforeTables,
    ...tableChanges,
    ...objects.afterTables,
  ];
  return {
    source,
    before,
    after,
    prefix,
    changes,
    objects,
    tableChanges,
  };
}

/** Inspect structural nodes and risks without requiring SQL rendering. */
export function compareSchemas(
  beforeSql: SchemaInput,
  afterSql: SchemaInput,
  target: Target,
  options: DiffOptions = {},
): AssessedChange[] {
  const { prefix, changes, before } = analyze(
    beforeSql,
    afterSql,
    target,
    options,
  );
  return assessChanges([...prefix.changes, ...changes], before, target, {
    timeZone: options.timeZone,
    structuredStatements: options.structuredStatements,
  });
}

// Never use an external definition to mask a parent dropped by this migration.
function requireParents(
  { source, after: schema }: Analysis,
  target: Target,
  options: DiffOptions,
) {
  const external =
    options.referenceSchema === undefined
      ? undefined
      : inputModel(ddl(options.referenceSchema, target), target, options);
  const parents = new Set<CreateTable>();
  const local = new Set<CreateTable>();
  for (const fk of schema.relationships) {
    const parent =
      schema.getTable(fk.table) ??
      (source.getTable(fk.table) ? undefined : external?.getTable(fk.table));
    if (
      !parent ||
      fk.references.some((name) => !parent.columns.some((c) => c.name === name))
    )
      throw new MigrationReviewError(
        "Unresolved foreign key to " + fk.table.join("."),
      );
    local.add(schema.getTable(fk.from)!);
    if (schema.getTable(fk.table)) local.add(parent);
    else parents.add(parent);
  }
  if (target.dialect === "mysql" && schema.relationships.length) {
    // Validate the final tables together, without diffing external tables or
    // requiring their own dependencies to be part of this migration.
    const tables = [...parents].map((t) => ({
      ...t,
      constraints: t.constraints.filter((c) => c.kind !== "ForeignKey"),
    }));
    const externalIndexes =
      external?.indexes.filter(
        (index) =>
          !index.inline && parents.has(external.getTable(index.table)!),
      ) ?? [];
    const localIndexes = schema.indexes.filter(
      (index) => !index.inline && local.has(schema.getTable(index.table)!),
    );
    const sql = generate(
      [...tables, ...local, ...externalIndexes, ...localIndexes],
      target,
    );
    const issue = validateSchema(sql, target).diagnostics.find(
      (d) =>
        d.code === "FK_TYPE_MISMATCH" ||
        d.code === "FK_ARITY" ||
        (parents.size > 0 && d.code === "FK_NON_UNIQUE"),
    );
    if (issue) throw new MigrationReviewError(issue.message, issue.table);
  }
}

/** Risk assessment only. No SQL is executed or sent to a database. */
export function planMigration(
  beforeSql: SchemaInput,
  afterSql: SchemaInput,
  target: Target,
  options: DiffOptions = {},
) {
  return assessMigration(
    analyze(beforeSql, afterSql, target, options),
    target,
    options,
  );
}

type Analysis = ReturnType<typeof analyze>;

function assessMigration(
  analysis: Analysis,
  target: Target,
  options: DiffOptions,
) {
  const { prefix, changes, before, after } = analysis;
  requireParents(analysis, target, options);
  const assessed = assessChanges(
    [...prefix.changes, ...changes],
    before,
    target,
    {
      timeZone: options.timeZone,
      structuredStatements: options.structuredStatements,
    },
  );
  return {
    summary: summarize(assessed),
    identical: assessed.length === 0,
    changes: assessed,
    suggestions: isAutomatic(options) ? [] : suggestRenames(before, after),
  };
}

/** Generate dependency-ordered SQL and verify it by replay. Never executes SQL. */
export function previewDDL(
  beforeSql: SchemaInput,
  afterSql: SchemaInput,
  target: Target,
  options: DiffOptions & { transaction?: boolean } = {},
): string {
  const analysis = analyze(beforeSql, afterSql, target, options);
  requireParents(analysis, target, options);
  return renderPreview(analysis, beforeSql, afterSql, target, options);
}

// Scope the shared models to this call. Replaying the emitted DDL below
// still builds an independent schema from the original source and SQL.
export function planWithPreview(
  beforeSql: SchemaInput,
  afterSql: SchemaInput,
  target: Target,
  options: DiffOptions & { transaction?: boolean },
) {
  const analysis = analyze(beforeSql, afterSql, target, options);
  const plan = assessMigration(analysis, target, options);
  const renames = options.renames ?? [];
  const moves: Moves = new Map();
  const blocked =
    isAutomatic(options) &&
    reviewReason(plan.changes, target.dialect === "postgresql");
  const sql = blocked
    ? ""
    : renderPreview(analysis, beforeSql, afterSql, target, options, moves);
  if (isAutomatic(options)) {
    plan.changes = combineColumnChanges(
      plan.changes,
      moves,
      analysis.source,
      target,
    );
    plan.summary = summarize(plan.changes);
  }
  return { source: analysis.source, plan, sql, renames, blocked };
}

function renderPreview(
  analysis: Analysis,
  beforeSql: SchemaInput,
  afterSql: SchemaInput,
  target: Target,
  options: DiffOptions & { transaction?: boolean },
  moves: Moves = new Map(),
): string {
  const { before, after, prefix, changes, objects, tableChanges } = analysis;
  const keys =
    target.dialect === "postgresql"
      ? resolveKeys(
          before,
          tableChanges,
          ddl(beforeSql, target, options.referenceSchema),
          target,
          options.transaction,
        )
      : undefined;
  const tableSQL = renderChanges(before, after, tableChanges, target, {
    transactional: options.transaction === true,
    targetSnapshot:
      typeof afterSql !== "string" ||
      options.mysqlOmittedTableOptions === "resetToDefaults",
    epochUnit: options.epochUnit,
    groupReplacements: isAutomatic(options),
    mysqlAlterIndexes: options.mysqlAlterIndexes,
    combineCompatibleAlters: options.combineCompatibleAlters,
    reviewOnly: options.reviewOnly === true && !isAutomatic(options),
  });
  // A new label cannot be used until commit. Permit unrelated table
  // operations, but retain the barrier for casts, values and expressions
  // with literal inputs that can resolve implicitly to an enum.
  if (
    options.transaction &&
    tableSQL &&
    objects.prefix.includes(" ADD VALUE ")
  ) {
    // Declaring a column of the enum type does not consume a label.
    // Converting existing values or evaluating expressions might.
    const tokens = tokenize(tableSQL, target);
    const types = new Set(
      changes
        .filter((c) => c.object === "enum" && c.kind === "alter")
        .map((c) => c.table.at(-1)!.toLowerCase()),
    );
    if (
      tokens.some((t) => t.kind === "string") ||
      (tokens.some((t) =>
        types.has(
          t.text.replace(/^"|"$/g, "").replaceAll('""', '"').toLowerCase(),
        ),
      ) &&
        tokens.some(
          (t) =>
            t.kind === "word" &&
            [
              "DEFAULT",
              "CHECK",
              "GENERATED",
              "USING",
              "TYPE",
              "PARTITION",
              "WHERE",
            ].includes(t.text.toUpperCase()),
        ))
    )
      throw new Error("Commit enum additions before dependent table changes");
  }
  let sql = [prefix.sql, objects.prefix, tableSQL, objects.suffix]
    .filter(Boolean)
    .join("\n");
  if (isAutomatic(options) && target.dialect === "mysql") {
    sql = optimizeMysqlColumns(
      analysis.source,
      after,
      sql,
      target,
      (table, name) => {
        const key = JSON.stringify(table);
        const columns = moves.get(key) ?? [];
        columns.push(name);
        moves.set(key, columns);
      },
    );
  }
  if (
    (prefix.changes.length || changes.length) &&
    (!sql ||
      analyze(
        (keys?.source ?? ddl(beforeSql, target, options.referenceSchema)) +
          "\n;\n" +
          sql,
        afterSql,
        target,
        {
          ignoreColumnOrder: options.ignoreColumnOrder,
          mysqlTableDefaults: options.mysqlTableDefaults,
          mysqlCharsetDefaultCollations: options.mysqlCharsetDefaultCollations,
          mysqlAutoIncrement: options.mysqlAutoIncrement,
          mysqlOmittedTableOptions: options.mysqlOmittedTableOptions,
          referenceSchema: options.referenceSchema,
        },
        typeof beforeSql !== "string",
      ).changes.length)
  )
    throw new MigrationReviewError("Incomplete DDL preview");
  return keys ? keys.resolve(sql) : sql;
}
export {
  planDeployment,
  columnOrderQuery,
  type DeploymentOptions,
} from "./deployment.js";
export {
  planPreflight,
  runPreflight,
  type PreflightCheck,
} from "./preflight.js";
export {
  assessImpact,
  type ImpactOptions,
  type TableImpact,
} from "./impact.js";
export type MigrationPlan = ReturnType<typeof planMigration>;
export type DeploymentPlan = ReturnType<
  typeof import("./deployment.js").planDeployment
>;
export type PreflightReport = Awaited<
  ReturnType<typeof import("./preflight.js").runPreflight>
>;
export type ImpactReport = Awaited<
  ReturnType<typeof import("./impact.js").assessImpact>
>;
export { inspectMysqlProgress } from "./mysql-progress.js";
export type MysqlProgress = ReturnType<
  typeof import("./mysql-progress.js").inspectMysqlProgress
>;
