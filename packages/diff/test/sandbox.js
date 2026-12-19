import { buildSchema, parse } from "sql-ddl-kit";

import {
  introspectSchema,
  compareSchemas,
  planDeployment,
} from "../dist/analysis.js";
/** Execute trusted fixtures only. The factory owns isolation and least-privilege access. */
export async function verifyMigration(before, after, target, options) {
  // Scope checks prevent verifying an empty projection of an unsupported
  // operation. They are not an isolation boundary for untrusted SQL.
  if (!target.version)
    throw new Error("Verification requires an explicit database version");
  for (const input of [before, after]) {
    for (const s of parse(input, target)) {
      if (
        (s.kind !== "CreateTable" &&
          s.kind !== "CreateIndex" &&
          s.kind !== "AlterTable") ||
        s.name.length > 1 ||
        (s.kind === "CreateTable" && (s.temporary || s.partitionOf)) ||
        (s.kind === "CreateIndex" && s.table.length !== 1) ||
        (s.kind === "AlterTable" &&
          (s.partitionLink ||
            s.actions.some(
              (a) =>
                a.kind === "SetSchema" ||
                (a.kind === "RenameTable" && a.to.length > 1),
            )))
      )
        throw new Error(
          "Verification requires unqualified table and index definitions",
        );
    }
  }
  const { forwardSQL: sql, rollbackSQL } = planDeployment(
    before,
    after,
    target,
    options,
  );
  if (options.verifyRollback && !rollbackSQL)
    throw new Error("No automatic rollback available");
  if (options.data?.checkRestored && !options.verifyRollback)
    throw new Error("Restoration checks require verifyRollback");
  const expectedModel = buildSchema(after, target);
  const capture = (db) => introspectSchema(db.query, target, db.schema);
  const actual = await options.createSandbox("actual");
  try {
    const expected = await options.createSandbox("expected");
    try {
      if (
        actual === expected ||
        actual.query === expected.query ||
        actual.schema === expected.schema
      )
        throw new Error(
          "Verification requires distinct sandboxes and schema names",
        );
      if ((await capture(actual)).sql || (await capture(expected)).sql)
        throw new Error("Verification sandboxes must be empty");
      if (before.trim()) await actual.execute(before);
      if (options.data) await options.data.seed(actual);
      const baseline = options.verifyRollback ? await capture(actual) : null;
      if (sql) await actual.execute(sql);
      if (after.trim()) await expected.execute(after);
      const observed = await capture(actual),
        desired = await capture(expected);
      const reference = buildSchema(desired.sql, target);
      if (
        reference.tables.length !== expectedModel.tables.length ||
        expectedModel.tables.some((t) => {
          const actualColumns = reference
            .getTable(t.name)
            ?.columns.map((c) => c.name);
          return (
            JSON.stringify(actualColumns) !==
            JSON.stringify(t.columns.map((c) => c.name))
          );
        }) ||
        expectedModel.indexes.some(
          (index) =>
            !reference.indexes.some(
              (i) =>
                JSON.stringify([i.table, i.name]) ===
                JSON.stringify([index.table, index.name]),
            ),
        )
      )
        throw new Error("Incomplete target catalog");
      const drift = compareSchemas(observed, desired, target);
      if (drift.length)
        throw new Error(
          "Catalog mismatch: " +
            JSON.stringify(
              drift.map(({ object, kind, table, name }) => ({
                object,
                kind,
                table,
                name,
              })),
            ),
        );
      if (options.data && (await options.data.check(actual)) !== true)
        throw new Error("Data verification failed");
      if (baseline) {
        await actual.execute(rollbackSQL);
        if (compareSchemas(await capture(actual), baseline, target).length)
          throw new Error("Rollback catalog mismatch");
        if (
          options.data?.checkRestored &&
          (await options.data.checkRestored(actual)) !== true
        )
          throw new Error("Rollback data verification failed");
      }
      return {
        rollbackChecked: !!baseline,
        restoredDataChecked: !!options.data?.checkRestored,
        sql,
        observed,
        desired,
        verifiedTables: reference.tables.length,
        dataChecked: !!options.data,
      };
    } finally {
      if (expected !== actual) await expected.dispose();
    }
  } finally {
    await actual.dispose();
  }
}
