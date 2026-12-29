import { indexOptions } from "./ddl-options.js";
import { indexParts, mysqlIndexAttributes } from "./index-parts.js";
import { dataType } from "./data-type.js";
import type { Statement, Constraint } from "../ast.js";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
import { expression } from "./expression.js";
export function objectStatement(
  s: Stream,
  d: Dialect,
  constraint: (column: string) => Constraint,
): Statement | undefined {
  const {
    here,
    span,
    need,
    eat,
    take,
    identifier,
    qualified,
    is,
    list,
    peek,
    fail,
  } = s;
  const start = here();
  if (eat("TRUNCATE")) {
    eat("TABLE");
    const names = d.multipleTruncate ? list(qualified) : [qualified()];
    let identity = null;
    if (d.multipleTruncate && (is("RESTART") || is("CONTINUE"))) {
      identity = take().text;
      need("IDENTITY");
    }
    const behavior =
      d.multipleTruncate && (is("CASCADE") || is("RESTRICT"))
        ? take().text
        : null;
    return { kind: "Truncate", names, identity, behavior, ...span(start) };
  }
  if (d.renameTable && eat("RENAME")) {
    need("TABLE");
    const name = qualified();
    need("TO");
    return { kind: "RenameTable", name, to: qualified(), ...span(start) };
  }
  const drop = is("DROP");
  const object = peek(1)?.text.toUpperCase();
  if (
    !(drop || is("CREATE")) ||
    !object ||
    ![
      "INDEX",
      "UNIQUE",
      "FULLTEXT",
      "SPATIAL",
      "SCHEMA",
      "DATABASE",
      "TYPE",
      "DOMAIN",
      "VIEW",
      "OR",
      "SEQUENCE",
      "EXTENSION",
    ].includes(object)
  )
    return;
  take();
  const unique = !drop && eat("UNIQUE");
  const fulltext = !drop && !unique && d.fulltextIndex && eat("FULLTEXT");
  const spatial =
    !drop && !unique && !fulltext && d.spatialIndex && eat("SPATIAL");
  if ((unique || fulltext || spatial) && !is("INDEX")) fail("Expected INDEX");
  const conditional = () => {
    if (!eat("IF")) return false;
    if (!drop) need("NOT");
    need("EXISTS");
    return true;
  };
  if (d.postgresExtensions && eat("EXTENSION")) {
    const condition = conditional(),
      name = identifier();
    if (drop) {
      const behavior = is("CASCADE") || is("RESTRICT") ? take().text : null;
      return {
        kind: "DropExtension",
        name,
        ifExists: condition,
        behavior,
        ...span(start),
      };
    }
    eat("WITH");
    const schema = eat("SCHEMA") ? identifier() : undefined;
    const version = eat("VERSION")
      ? peek()?.kind === "string"
        ? take().text
        : fail("Expected extension version string")
      : undefined;
    return {
      kind: "CreateExtension",
      name,
      ifNotExists: condition,
      schema,
      version,
      cascade: eat("CASCADE"),
      ...span(start),
    };
  }
  if (object === "VIEW" || object === "OR") {
    const replace = !drop && eat("OR");
    if (replace) need("REPLACE");
    need("VIEW");
    const ifExists = drop && conditional(),
      name = qualified();
    if (drop) {
      const behavior =
        d.postgresExtensions && (is("CASCADE") || is("RESTRICT"))
          ? take().text
          : undefined;
      return {
        kind: "DropView",
        ifExists,
        name,
        ...(behavior ? { behavior } : {}),
        ...span(start),
      };
    }
    need("AS");
    need("SELECT");
    const columns = eat("*") ? [] : list(qualified);
    need("FROM");
    const from = qualified();
    const where = eat("WHERE") ? expression(s, d) : undefined;
    return {
      kind: "CreateView",
      name,
      replace,
      columns,
      from,
      where,
      ...span(start),
    };
  }
  if (d.domains && eat("DOMAIN")) {
    const ifExists = drop && conditional(),
      name = qualified();
    if (drop) return { kind: "DropDomain", ifExists, name, ...span(start) };
    eat("AS");
    const type = dataType(s, d),
      constraints: Constraint[] = [];
    while (peek() && !is(";")) {
      const c = constraint("VALUE");
      if (!["Default", "Null", "NotNull", "Check"].includes(c.kind))
        fail("Invalid domain constraint");
      constraints.push(c);
    }
    return {
      kind: "CreateDomain",
      name,
      dataType: type,
      constraints,
      ...span(start),
    };
  }
  if (d.sequences && eat("SEQUENCE")) {
    const condition = conditional(),
      name = qualified();
    if (drop)
      return {
        kind: "DropSequence",
        ifExists: condition,
        name,
        ...span(start),
      };
    const options = sequenceOptions(s);
    return {
      kind: "CreateSequence",
      name,
      ifNotExists: condition,
      options,
      ...span(start),
    };
  }
  if (eat("INDEX")) {
    const hints =
      d.indexMethods && eat("CONCURRENTLY") ? { concurrently: true } : {};
    const condition = d.indexConditions && conditional();
    const name =
      d.indexMethods && !drop && !condition && is("ON") ? [] : qualified();
    if (drop) {
      const table = d.dropIndexOn ? (need("ON"), qualified()) : undefined;
      return {
        kind: "DropIndex",
        ...(d.dropIndexOn ? indexOptions(s) : hints),
        name,
        table,
        ifExists: condition,
        ...span(start),
      };
    }
    need("ON");
    const only = d.postgresExtensions && eat("ONLY");
    const table = qualified();
    const method = d.indexMethods && eat("USING") ? identifier() : undefined;
    const columns = indexParts(s, d);
    let include;
    if (d.indexMethods && eat("INCLUDE")) {
      need("(");
      include = list(identifier);
      need(")");
    }
    let options;
    if (d.indexMethods && eat("WITH")) {
      need("(");
      options = list(() => {
        const name = identifier();
        need("=");
        const t = peek();
        if (!t || t.kind === "symbol")
          return fail("Expected index option value");
        return { name, value: take().text };
      });
      need(")");
    }
    const where = d.partialIndex && eat("WHERE") ? expression(s, d) : undefined;
    return {
      kind: "CreateIndex",
      ...(only && { only }),
      ...(include && { include }),
      ...(d.inlineIndexes ? mysqlIndexAttributes(s, fulltext) : {}),
      ...(d.dropIndexOn ? indexOptions(s) : hints),
      name,
      table,
      unique,
      ...(method ? { method } : {}),
      ...(options ? { options } : {}),
      ...(fulltext ? { fulltext } : {}),
      ...(spatial ? { spatial } : {}),
      columns,
      where,
      ifNotExists: condition,
      ...span(start),
    };
  }
  if (d.enumTypes && eat("TYPE")) {
    const ifExists = drop && conditional(),
      name = qualified();
    if (drop) return { kind: "DropType", ifExists, name, ...span(start) };
    need("AS");
    need("ENUM");
    need("(");
    const values = is(")")
      ? []
      : list(() =>
          peek()?.kind === "string" ? take().text : fail("Expected enum label"),
        );
    need(")");
    return { kind: "CreateEnum", name, values, ...span(start) };
  }
  const schema = eat("SCHEMA");
  if (!schema) need("DATABASE");
  const condition = (schema || drop || d.conditionalDatabase) && conditional();
  const kind = schema
    ? drop
      ? "DropSchema"
      : "CreateSchema"
    : drop
      ? "DropDatabase"
      : "CreateDatabase";
  const name = identifier();
  const behavior =
    kind === "DropSchema" &&
    d.postgresExtensions &&
    (is("CASCADE") || is("RESTRICT"))
      ? take().text
      : undefined;
  return {
    kind,
    name,
    conditional: condition,
    ...(behavior ? { behavior } : {}),
    ...span(start),
  };
}

export function sequenceOptions(s: Stream) {
  const { here, peek, is, eat, need, take, qualified, fail } = s;
  const options: string[] = [];
  while (peek() && !is(";")) {
    const mark = here();
    if (eat("AS")) {
      if (
        !["SMALLINT", "INTEGER", "INT", "INT2", "INT4", "INT8", "BIGINT"].some(
          is,
        )
      )
        fail("Expected sequence type");
      take();
    } else if (eat("NO")) {
      if (!eat("CYCLE") && !eat("MINVALUE")) need("MAXVALUE");
    } else if (eat("OWNED")) {
      need("BY");
      if (!eat("NONE")) qualified();
    } else if (!eat("CYCLE")) {
      if (eat("START")) eat("WITH");
      else if (eat("INCREMENT")) eat("BY");
      else if (!eat("CACHE") && !eat("MINVALUE")) need("MAXVALUE");
      if (!eat("-")) eat("+");
      if (!/^\d+$/.test(peek()?.text ?? "")) fail("Expected integer");
      take();
    }
    options.push(s.source(mark));
  }
  return options;
}
