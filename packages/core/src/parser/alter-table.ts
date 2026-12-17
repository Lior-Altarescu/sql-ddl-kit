import { expression } from "./expression.js";
import { dataType } from "./data-type.js";
import type { AlterTable, AlterAction } from "../ast.js";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
import type { columnGrammar } from "./columns.js";

export function alterTable(
  input: Stream,
  dialect: Dialect,
  columns: ReturnType<typeof columnGrammar>,
): AlterTable {
  const { here, span, is, eat, need, identifier, list, qualified, take } =
    input;
  const { column, constraint, isTableConstraint } = columns;
  function definition() {
    const col = column(dialect.modifyColumn);
    const position =
      dialect.modifyColumn &&
      (eat("FIRST")
        ? { first: true as const }
        : eat("AFTER")
          ? { after: identifier() }
          : undefined);
    return position ? { column: col, position } : { column: col };
  }
  function alterAction(): AlterAction {
    const start = here();
    if (dialect.alterColumnType && eat("SET")) {
      need("SCHEMA");
      return { kind: "SetSchema", schema: identifier(), ...span(start) };
    }
    if (dialect.alterColumnType && eat("VALIDATE")) {
      need("CONSTRAINT");
      return { kind: "ValidateConstraint", name: identifier(), ...span(start) };
    }
    if (dialect.modifyColumn && eat("CHANGE")) {
      eat("COLUMN");
      return {
        kind: "ChangeColumn",
        name: identifier(),
        ...definition(),
        ...span(start),
      };
    }
    if (dialect.modifyColumn && eat("MODIFY")) {
      eat("COLUMN");
      return { kind: "ModifyColumn", ...definition(), ...span(start) };
    }
    if (eat("ALTER")) {
      eat("COLUMN");
      const name = identifier();
      if (
        dialect.alterColumnType &&
        (is("TYPE") ||
          (is("SET") && input.peek(1)?.text.toUpperCase() === "DATA"))
      ) {
        if (eat("SET")) need("DATA");
        need("TYPE");
        const type = dataType(input, dialect);
        const using = eat("USING") ? expression(input, dialect) : undefined;
        return {
          kind: "AlterType",
          name,
          dataType: type,
          using,
          ...span(start),
        };
      }
      const set = eat("SET");
      if (!set) need("DROP");
      if (
        dialect.alterColumnType &&
        !set &&
        (is("EXPRESSION") || is("IDENTITY"))
      ) {
        const kind = eat("EXPRESSION") ? "DropExpression" : "DropIdentity";
        if (kind === "DropIdentity") need("IDENTITY");
        const ifExists = eat("IF");
        if (ifExists) need("EXISTS");
        return { kind, name, ifExists, ...span(start) };
      }
      if (dialect.alterColumnType && eat("NOT")) {
        need("NULL");
        return {
          kind: set ? "SetNotNull" : "DropNotNull",
          name,
          ...span(start),
        };
      }
      need("DEFAULT");
      if (set)
        return {
          kind: "SetDefault",
          name,
          tree: expression(input, dialect),
          ...span(start),
        };
      return { kind: "DropDefault", name, ...span(start) };
    }
    if (eat("ADD")) {
      if (isTableConstraint()) {
        const c = constraint();
        if (
          dialect.alterColumnType &&
          (c.kind === "ForeignKey" || c.kind === "Check") &&
          eat("NOT")
        ) {
          need("VALID");
          c.notValid = true;
        }
        return { kind: "AddConstraint", constraint: c, ...span(start) };
      }
      eat("COLUMN");
      const ifNotExists = dialect.alterIfExists && eat("IF");
      if (ifNotExists) {
        need("NOT");
        need("EXISTS");
      }
      return {
        kind: "AddColumn",
        ifNotExists,
        ...definition(),
        ...span(start),
      };
    }
    if (eat("DROP")) {
      if (dialect.modifyColumn) {
        if (eat("PRIMARY")) {
          need("KEY");
          return {
            kind: "DropKey",
            key: "PRIMARY KEY",
            name: "PRIMARY",
            ...span(start),
          };
        }
        if (eat("FOREIGN")) {
          need("KEY");
          return {
            kind: "DropKey",
            key: "FOREIGN KEY",
            name: identifier(),
            ...span(start),
          };
        }
        if (eat("INDEX") || eat("KEY"))
          return {
            kind: "DropKey",
            key: "INDEX",
            name: identifier(),
            ...span(start),
          };
        if (eat("CHECK"))
          return {
            kind: "DropKey",
            key: "CHECK",
            name: identifier(),
            ...span(start),
          };
      }
      const key = eat("CONSTRAINT");
      if (!key) eat("COLUMN");
      const ifExists = dialect.alterIfExists && eat("IF");
      if (ifExists) need("EXISTS");
      const name = identifier(),
        behavior =
          dialect.dropColumnBehavior && (is("RESTRICT") || is("CASCADE"))
            ? take().text
            : null;
      return {
        kind: key ? "DropConstraint" : "DropColumn",
        name,
        ifExists,
        behavior,
        ...span(start),
      };
    }
    need("RENAME");
    if (eat("TO"))
      return { kind: "RenameTable", to: qualified(), ...span(start) };
    if (
      dialect.alterColumnType ? eat("CONSTRAINT") : eat("INDEX") || eat("KEY")
    ) {
      const name = identifier();
      need("TO");
      return {
        kind: dialect.alterColumnType ? "RenameConstraint" : "RenameIndex",
        name,
        to: identifier(),
        ...span(start),
      };
    }
    if (dialect.optionalRenameColumn) eat("COLUMN");
    else need("COLUMN");
    const name = identifier();
    need("TO");
    return { kind: "RenameColumn", name, to: identifier(), ...span(start) };
  }
  const start = here();
  need("ALTER");
  need("TABLE");
  const ifExists = dialect.alterIfExists && eat("IF");
  if (ifExists) need("EXISTS");
  const only = dialect.postgresExtensions && eat("ONLY");
  const name = qualified(),
    actions = list(alterAction);
  return {
    kind: "AlterTable",
    name,
    ifExists,
    ...(only && { only }),
    actions,
    ...span(start),
  };
}
