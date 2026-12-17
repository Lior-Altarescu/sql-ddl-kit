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
      (peek()?.kind === "word" || peek()?.kind === "identifier")
        ? qualified()
        : undefined;
    return {
      ...item,
      ...(prefix === undefined ? {} : { prefix }),
      ...(operatorClass ? { operatorClass } : {}),
      order: is("ASC") || is("DESC") ? take().text : null,
    };
  });
  need(")");
  return parts;
}
