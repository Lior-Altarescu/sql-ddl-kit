import { identityOption } from "../dialects/postgres-identity.js";
import { ddlOption } from "./ddl-options.js";
import { mysqlTableOption } from "../dialects/mysql.js";
import { partitionGrammar } from "./partitions.js";
import { expression } from "./expression.js";
import { dataType } from "./data-type.js";
import type { AlterTable, AlterAction, DdlOptions } from "../ast.js";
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
      if (dialect.inlineIndexes && eat("INDEX")) {
        const name = identifier();
        if (input.visibilityGuard() === "80023")
          input.fail("Column visibility guard on index");
        const invisible = eat("INVISIBLE");
        if (!invisible) need("VISIBLE");
        return {
          kind: "AlterIndexVisibility",
          name,
          invisible,
          ...span(start),
        };
      }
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
      if (dialect.identity && eat("ADD")) {
        const identity = constraint(name);
        if (identity.kind !== "Identity")
          return input.fail("Expected GENERATED AS IDENTITY");
        return { kind: "AddIdentity", name, identity, ...span(start) };
      }
      const set = eat("SET");
      if (dialect.postgresExtensions && set && eat("EXPRESSION")) {
        need("AS");
        return {
          kind: "SetExpression",
          name,
          ...columns.value(true),
          ...span(start),
        };
      }
      if (dialect.identity && set && !is("NOT") && !is("DEFAULT")) {
        const options: Record<string, string> = {};
        let generation: "always" | "by default" | undefined;
        const seen = new Set<string>();
        do {
          if (eat("GENERATED")) {
            if (generation) input.fail("Duplicate identity generation");
            if (eat("BY")) {
              need("DEFAULT");
              generation = "by default";
            } else {
              need("ALWAYS");
              generation = "always";
            }
          } else {
            const [key, value] = identityOption(input, seen);
            if (
              ![
                "CACHE",
                "MINVALUE",
                "MAXVALUE",
                "CYCLE",
                "INCREMENT",
                "START",
              ].includes(key)
            )
              input.fail("Unsupported SET identity option");
            options[key] = value;
          }
        } while (eat("SET"));
        return {
          kind: "SetIdentity",
          name,
          options,
          generation,
          ...span(start),
        };
      }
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
        const c = constraint(undefined, true, true);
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
  const name = qualified();
  if (dialect.postgresExtensions && !only && (is("ATTACH") || is("DETACH"))) {
    const attach = take().text.toUpperCase() === "ATTACH";
    need("PARTITION");
    const child = qualified();
    const bound = attach
      ? partitionGrammar(input, dialect).partitionBound()
      : null;
    return {
      kind: "AlterTable",
      name,
      ifExists,
      actions: [],
      partitionLink: { child, bound },
      ...span(start),
    };
  }
  if (dialect.modifyColumn) {
    const base = { kind: "AlterTable" as const, name, ifExists, actions: [] };
    if (is("ADD") && input.peek(1)?.text.toUpperCase() === "PARTITION") {
      need("ADD");
      need("PARTITION");
      const addPartitions = partitionGrammar(input, dialect).listAdditions();
      return { ...base, addPartitions, ...span(start) };
    }
    if (is("PARTITION")) {
      const partitionBy = partitionGrammar(input, dialect).partitionBy()!;
      return { ...base, partitionBy, ...span(start) };
    }
    if (eat("REMOVE")) {
      need("PARTITIONING");
      return { ...base, partitionBy: null, ...span(start) };
    }
    const hints: DdlOptions = {};
    const actions: AlterAction[] = [];
    let options: Record<string, string> | undefined;
    do {
      if (ddlOption(input, hints)) continue;
      if (
        [
          "DEFAULT",
          "ENGINE",
          "AUTO_INCREMENT",
          "CHARACTER",
          "CHARSET",
          "COLLATE",
          "COMMENT",
          "ROW_FORMAT",
          "KEY_BLOCK_SIZE",
        ].some(is)
      ) {
        const opt = mysqlTableOption(input);
        (options ??= {})[opt.name] = opt.value;
      } else actions.push(alterAction());
    } while (eat(","));
    const remove = eat("REMOVE");
    if (remove) need("PARTITIONING");
    return {
      ...base,
      ...(remove && { partitionBy: null }),
      ...hints,
      ...(options && { options }),
      actions,
      ...span(start),
    };
  }
  const actions = list(alterAction);
  return {
    kind: "AlterTable",
    name,
    ifExists,
    ...(only && { only }),
    actions,
    ...span(start),
  };
}
