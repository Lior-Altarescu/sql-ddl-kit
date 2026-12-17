import { partitionGrammar } from "./partitions.js";
import { setting, lexicalSetting } from "../dialects/session.js";
import { objectStatement } from "./objects.js";
import { alterTable } from "./alter-table.js";
import { scan } from "../lexer.js";
import { resolveDialect, type Target } from "../dialects/index.js";
import type { Statement, Column, Constraint } from "../ast.js";
import { stream } from "./stream.js";
import { columnGrammar } from "./columns.js";
export function parse(sql: string, target: Target): Statement[] {
  const dialect = resolveDialect(target);
  const input = stream(sql, scan(sql, dialect), dialect.normalizeIdentifier);
  const { here, span, is, eat, need, list, qualified, peek, take } = input;
  const partitions = partitionGrammar(input, dialect);
  const grammar = columnGrammar(input, dialect);
  const { column, constraint, isTableConstraint } = grammar;
  function statement(): Statement {
    if (is("SET")) {
      const mark = here(),
        parts: string[] = [];
      while (peek() && !is(";")) parts.push(take().text);
      const change = setting(parts, dialect.postgresExtensions);
      if (!change) return input.fail("Unsupported session setting");
      lexicalSetting(dialect, change);
      return {
        kind: "SetSession",
        ...change,
        sql: input.source(mark),
        ...span(mark),
      };
    }
    if (is("ALTER")) return alterTable(input, dialect, grammar);
    const other = objectStatement(input, dialect, constraint);
    if (other) return other;
    const start = here(),
      drop = eat("DROP");
    if (!drop) need("CREATE");
    const temporary =
      (!drop || dialect.dropTemporary) &&
      (eat("TEMPORARY") || (dialect.shortTemp && eat("TEMP")));
    need("TABLE");
    const conditional = eat("IF");
    if (conditional) {
      if (!drop) need("NOT");
      need("EXISTS");
    }
    if (drop) {
      const names = list(qualified),
        behavior = is("CASCADE") || is("RESTRICT") ? take().text : null;
      return {
        kind: "DropTable",
        names,
        ifExists: conditional,
        temporary,
        behavior,
        ...span(start),
      };
    }
    const name = qualified(),
      columns: Column[] = [],
      constraints: Constraint[] = [];
    const partitionOf =
      dialect.postgresExtensions && is("PARTITION")
        ? partitions.partitionOf()
        : undefined;
    if (!partitionOf) {
      need("(");
      if (!dialect.emptyTable || !is(")"))
        do {
          if (isTableConstraint()) constraints.push(constraint());
          else columns.push(column());
        } while (eat(","));
      need(")");
    }
    const names = new Set<string>();
    for (const c of columns) {
      const key =
        dialect.identifierQuote === "`" ? c.name.toLowerCase() : c.name;
      if (names.has(key)) input.fail("Duplicate column " + c.name);
      names.add(key);
    }
    const options = dialect.tableOptions(input);
    const partitionBy = partitions.partitionBy();
    return {
      kind: "CreateTable",
      name,
      columns,
      constraints,
      temporary,
      ifNotExists: conditional,
      options,
      ...(partitionBy ? { partitionBy } : {}),
      ...(partitionOf ? { partitionOf } : {}),
      ...span(start),
    };
  }
  const result: Statement[] = [];
  while (peek()) {
    if (eat(";")) continue;
    const node = statement();
    if (node.kind === "CreateExtension")
      dialect.extensions.set(node.name, node.schema);
    if (node.kind === "DropExtension") dialect.extensions.delete(node.name);
    result.push(node);
    if (peek()) need(";");
  }
  return result;
}
