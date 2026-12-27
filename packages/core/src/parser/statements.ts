import { partitionGrammar } from "./partitions.js";
import { setting, lexicalSetting } from "../dialects/session.js";
import { objectStatement, sequenceOptions } from "./objects.js";
import { alterTable } from "./alter-table.js";
import { scan } from "../lexer.js";
import { resolveDialect, type Target } from "../dialects/index.js";
import type { Statement, Column, Constraint, CreateTable } from "../ast.js";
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
    if (
      dialect.sequences &&
      is("ALTER") &&
      peek(1)?.text.toUpperCase() === "SEQUENCE"
    ) {
      const start = here();
      take();
      take();
      const name = qualified(),
        options = sequenceOptions(input);
      if (!options.length) input.fail("Expected sequence options");
      return { kind: "AlterSequence", name, options, ...span(start) };
    }
    if (
      dialect.enumTypes &&
      is("ALTER") &&
      peek(1)?.text.toUpperCase() === "TYPE"
    ) {
      const start = here();
      take();
      take();
      const name = qualified();
      need("ADD");
      need("VALUE");
      const literal = () =>
        peek()?.kind === "string"
          ? take().text
          : input.fail("Expected enum label");
      const value = literal();
      return {
        kind: "AddEnumValue",
        name,
        value,
        ...(eat("BEFORE") ? { before: literal() } : {}),
        ...span(start),
      };
    }
    if (
      dialect.postgresExtensions &&
      is("ALTER") &&
      peek(1)?.text.toUpperCase() === "EXTENSION"
    ) {
      const start = here();
      take();
      take();
      const name = input.identifier();
      need("UPDATE");
      const version = eat("TO")
        ? peek()?.kind === "string"
          ? take().text
          : input.fail("Expected extension version string")
        : undefined;
      return { kind: "AlterExtension", name, version, ...span(start) };
    }
    if (
      dialect.postgresExtensions &&
      is("ALTER") &&
      peek(1)?.text.toUpperCase() === "INDEX"
    ) {
      const start = here();
      take();
      take();
      const name = qualified();
      need("ATTACH");
      need("PARTITION");
      return {
        kind: "AttachIndexPartition",
        name,
        child: qualified(),
        ...span(start),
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
    if (dialect.inlineIndexes && eat("LIKE")) {
      return {
        kind: "CreateTable",
        name,
        temporary,
        ifNotExists: conditional,
        columns,
        constraints,
        options: {},
        mysqlLike: qualified(),
        ...span(start),
      };
    }
    const local: NonNullable<CreateTable["partitionOverrides"]> = [];
    const partitionOf =
      dialect.postgresExtensions && is("PARTITION")
        ? partitions.partitionOf(() => {
            if (!eat("(")) return;
            do {
              if (isTableConstraint()) local.push({ constraint: constraint() });
              else {
                const column = input.identifier();
                if (eat("WITH")) need("OPTIONS");
                do local.push({ column, constraint: constraint(column) });
                while (!is(",") && !is(")"));
              }
            } while (eat(","));
            need(")");
          })
        : undefined;
    let likeWithDefaultsAndConstraints: string[] | undefined;
    if (!partitionOf) {
      need("(");
      if (!dialect.emptyTable || !is(")"))
        do {
          if (dialect.postgresExtensions && eat("LIKE")) {
            if (likeWithDefaultsAndConstraints || columns.length)
              input.fail("Expected a single leading LIKE");
            likeWithDefaultsAndConstraints = qualified();
            for (const option of ["DEFAULTS", "CONSTRAINTS", "GENERATED"]) {
              need("INCLUDING");
              need(option);
            }
          } else if (isTableConstraint()) constraints.push(constraint());
          else columns.push(column());
          grammar.checkKeySeparator();
          if (is(",") && input.peek(1)?.text === ")")
            input.fail("Trailing comma ',' before ')'. Remove the comma");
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
      ...(likeWithDefaultsAndConstraints
        ? { likeWithDefaultsAndConstraints }
        : {}),
      ...(partitionBy ? { partitionBy } : {}),
      ...(partitionOf ? { partitionOf } : {}),
      ...(local.length ? { partitionOverrides: local } : {}),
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
