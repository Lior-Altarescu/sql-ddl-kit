import type { Statement, AlterTable } from "sql-ddl-kit";

// Only fold adjacent statements produced by the renderer. Never cross an
// intervening dependency, or mix virtual and stored column operations.
function plainAdds(s: AlterTable) {
  return (
    s.actions.length > 0 &&
    s.actions.every(
      (a) =>
        a.kind === "AddColumn" &&
        a.column.constraints.every(
          (c) =>
            c.kind === "Null" ||
            c.kind === "NotNull" ||
            (c.kind === "Default" && c.expression.toUpperCase() === "NULL"),
        ),
    )
  );
}

export function combineAlters(statements: Statement[]) {
  const result: Statement[] = [];
  for (const s of statements) {
    const prev = result.at(-1);
    if (
      s.kind === "AlterTable" &&
      prev?.kind === "AlterTable" &&
      JSON.stringify(prev.name) === JSON.stringify(s.name)
    ) {
      if (plainAdds(prev) && plainAdds(s)) {
        result[result.length - 1] = {
          ...prev,
          actions: [...prev.actions, ...s.actions],
        };
        continue;
      }
      // REMOVE PARTITIONING is a trailing clause, outside the action list.
      // Replace the clustered key before removing its former column.
      const remove = result.at(-2);
      const [drop, add] = prev.actions;
      if (
        remove?.kind === "AlterTable" &&
        remove.partitionBy === null &&
        JSON.stringify(remove.name) === JSON.stringify(s.name) &&
        prev.actions.length === 2 &&
        drop.kind === "DropKey" &&
        drop.key === "PRIMARY KEY" &&
        add.kind === "AddConstraint" &&
        add.constraint.kind === "PrimaryKey" &&
        s.actions.length === 1 &&
        s.actions[0].kind === "DropColumn"
      ) {
        result.splice(-2, 2, { ...remove, actions: [drop, add, s.actions[0]] });
        continue;
      }
    }
    result.push(s);
  }
  return result;
}
