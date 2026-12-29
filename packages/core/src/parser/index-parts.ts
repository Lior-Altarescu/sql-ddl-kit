import type { IndexPart } from "../ast.js";
import type { Stream } from "./stream.js";
import type { Dialect } from "../dialects/index.js";
import { expression } from "./expression.js";

export function indexParts(s: Stream, d: Dialect): IndexPart[] {
  const { need, list, is, peek, identifier, qualified, take } = s;
  need("(");
  const parts = list(() => {
    const item =
      is("(") || (d.indexMethods && peek(1)?.text === "(")
        ? { name: null, expression: expression(s, d) }
        : { name: identifier() };
    let prefix: number | undefined;
    if (d.inlineIndexes && item.name !== null && s.eat("(")) {
      const token = peek();
      if (
        !token ||
        !/^\d+$/.test(token.text) ||
        !Number.isSafeInteger(+token.text) ||
        +token.text < 1
      )
        return s.fail("Expected a positive index prefix length");
      prefix = Number(take().text);
      need(")");
    }
    const operatorClass =
      d.indexMethods &&
      !is("ASC") &&
      !is("DESC") &&
      !is("NULLS") &&
      (peek()?.kind === "word" || peek()?.kind === "identifier")
        ? qualified()
        : undefined;
    const order = is("ASC") || is("DESC") ? take().text : null;
    let nulls: "FIRST" | "LAST" | undefined;
    if (d.indexMethods && s.eat("NULLS"))
      nulls = s.eat("FIRST") ? "FIRST" : (need("LAST"), "LAST");
    return {
      ...item,
      ...(prefix === undefined ? {} : { prefix }),
      ...(operatorClass ? { operatorClass } : {}),
      order,
      ...(nulls && { nulls }),
    };
  });
  need(")");
  return parts;
}

export function mysqlIndexAttributes(
  s: Stream,
  fulltext: boolean,
  btree = false,
) {
  if (!btree && !fulltext && s.eat("USING")) {
    s.need("BTREE");
    btree = true;
  }
  let comment;
  if (s.eat("COMMENT")) {
    if (s.peek()?.kind !== "string") s.fail("Expected index comment");
    comment = s.take().text;
  }
  const parser =
    fulltext && s.eat("WITH") ? (s.need("PARSER"), s.identifier()) : undefined;
  if (s.is("INVISIBLE") && s.visibilityGuard() === "80023")
    s.fail("Column visibility guard on index");
  const invisible = s.eat("INVISIBLE");
  if (!invisible) s.eat("VISIBLE");
  return {
    ...(btree && { mysqlBtree: true }),
    ...(comment && { indexComment: comment }),
    ...(parser ? { parser } : {}),
    ...(invisible ? { invisible } : {}),
  };
}
