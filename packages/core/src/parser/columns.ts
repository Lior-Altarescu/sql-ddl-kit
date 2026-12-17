import { identityOptions } from "../dialects/postgres-identity.js";
import { mysqlCollation } from "../dialects/mysql-types.js";
import { indexParts } from "./index-parts.js";
import { expression } from "./expression.js";
import { dataType } from "./data-type.js";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
import type { Column, Constraint } from "../ast.js";
export function columnGrammar(input: Stream, dialect: Dialect) {
  const {
    here,
    span,
    fail,
    is,
    eat,
    need,
    identifier,
    qualified,
    keys,
    source,
    peek,
  } = input;
  function value(grouped: boolean) {
    if (grouped) need("(");
    const start = here(),
      tree = expression(input, dialect),
      text = source(start);
    if (grouped) need(")");
    return { expression: text, tree };
  }
  function constraint(column?: string, first = true): Constraint {
    const start = here(),
      named = eat("CONSTRAINT") ? { name: identifier() } : {};
    const finish = () => ({ ...named, ...span(start) });
    const cols = () => (column === undefined ? keys() : [column]);
    if (eat("PRIMARY")) {
      need("KEY");
      return { kind: "PrimaryKey", columns: cols(), ...finish() };
    }
    if (
      column === undefined &&
      dialect.inlineIndexes &&
      (is("INDEX") || is("KEY") || is("UNIQUE"))
    ) {
      const unique = eat("UNIQUE");
      if (!eat("KEY")) eat("INDEX");
      const indexName = is("(") ? undefined : identifier();
      const parts = indexParts(input, dialect);
      const columns = parts.flatMap((p) => (p.name === null ? [] : [p.name]));
      const complex = parts.some(
        (p) => p.name === null || p.order || p.prefix !== undefined,
      );
      if (unique && !indexName && !complex)
        return { kind: "Unique", columns, ...finish() };
      return {
        kind: "Index",
        unique,
        indexName,
        columns,
        ...(complex ? { parts } : {}),
        ...finish(),
      };
    }
    if (eat("UNIQUE")) {
      if (dialect.uniqueKey) eat("KEY");
      return { kind: "Unique", columns: cols(), ...finish() };
    }
    if (eat("CHECK")) {
      const check = value(true);
      let enforced;
      if (eat("ENFORCED")) enforced = true;
      else if (is("NOT") && peek(1)?.text.toUpperCase() === "ENFORCED") {
        input.take();
        input.take();
        enforced = false;
      }
      return {
        kind: "Check",
        ...check,
        ...(enforced === undefined ? {} : { enforced }),
        ...finish(),
      };
    }
    if (column === undefined || is("REFERENCES")) {
      if (column === undefined) {
        need("FOREIGN");
        need("KEY");
      }
      const columns = cols();
      need("REFERENCES");
      const table = qualified(),
        references = dialect.optionalReferenceColumns && !is("(") ? [] : keys();
      const first = here();
      while (eat("ON")) {
        if (!eat("DELETE")) need("UPDATE");
        if (eat("SET")) {
          if (!eat("NULL")) need("DEFAULT");
        } else if (eat("NO")) need("ACTION");
        else if (!eat("CASCADE")) need("RESTRICT");
      }
      return {
        kind: "ForeignKey",
        columns,
        table,
        references,
        actions: here() === first ? "" : source(first),
        ...finish(),
      };
    }
    if (dialect.columnAttributes && eat("COMMENT")) {
      if (peek()?.kind !== "string") fail("Expected comment string");
      return { kind: "Comment", text: input.take().text, ...finish() };
    }
    if (dialect.columnAttributes && eat("ON")) {
      need("UPDATE");
      return {
        kind: "OnUpdate",
        tree: expression(input, dialect),
        ...finish(),
      };
    }
    if (eat("NOT")) {
      need("NULL");
      return { kind: "NotNull", ...finish() };
    }
    if (eat("NULL")) return { kind: "Null", ...finish() };
    if (eat("DEFAULT"))
      return { kind: "Default", ...value(false), ...finish() };
    if (dialect.autoIncrement && eat("AUTO_INCREMENT"))
      return { kind: "AutoIncrement", ...finish() };
    if (is("GENERATED") || (dialect.shorthandGenerated && is("AS"))) {
      if (dialect.shorthandGenerated && (!first || named.name))
        fail(
          "MySQL generated expression must immediately follow the data type",
        );
      let generation: "always" | "by default" = "always";
      if (eat("GENERATED")) {
        if (dialect.identity && eat("BY")) {
          need("DEFAULT");
          generation = "by default";
        } else need("ALWAYS");
      }
      need("AS");
      if (dialect.identity && eat("IDENTITY"))
        return {
          kind: "Identity",
          generation,
          options: is("(") ? identityOptions(input) : "",
          ...finish(),
        };
      if (generation !== "always") fail("Expected IDENTITY");
      const generated = value(true),
        storage = eat("STORED") ? "stored" : eat("VIRTUAL") ? "virtual" : null;
      return { kind: "Generated", ...generated, storage, ...finish() };
    }
    return fail("Unsupported column clause");
  }
  function column(positioned = false): Column {
    const start = here(),
      name = identifier(),
      type = dataType(input, dialect),
      constraints: Constraint[] = [];
    let visibility: Column["visibility"];
    while (
      peek() &&
      !is(";") &&
      !is(",") &&
      !is(")") &&
      !(positioned && (is("FIRST") || is("AFTER")))
    ) {
      if (dialect.columnAttributes && (is("VISIBLE") || is("INVISIBLE"))) {
        visibility = is("VISIBLE") ? "visible" : "invisible";
        input.take();
      } else if (dialect.columnAttributes && is("COLLATE")) {
        mysqlCollation(input, type.modifiers);
      } else {
        constraints.push(
          constraint(name, constraints.length === 0 && !visibility),
        );
      }
    }
    if (dialect.strictColumnConstraints) {
      const kinds = constraints.map((c) => c.kind);
      if (kinds.includes("Null") && kinds.includes("NotNull"))
        fail("Conflicting nullability");
      for (const k of [
        "Default",
        "PrimaryKey",
        "Identity",
        "Generated",
      ] as const)
        if (kinds.indexOf(k) !== kinds.lastIndexOf(k)) fail("Duplicate " + k);
    }
    return {
      kind: "Column",
      name,
      dataType: type,
      ...(visibility && { visibility }),
      constraints,
      ...span(start),
    };
  }

  const isTableConstraint = () =>
    ["PRIMARY", "UNIQUE", "FOREIGN", "CHECK", "CONSTRAINT"].some(is) ||
    (dialect.inlineIndexes && (is("KEY") || is("INDEX")));
  return { column, constraint, isTableConstraint };
}
