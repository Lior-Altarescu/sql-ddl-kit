import { tokenize, type SchemaObject, type Target } from "sql-ddl-kit";

// Inspect tokens, never strings or comments that happen to mention dialect keywords.
export function checkMysqlFeatures(sql: string, target: Target) {
  if (!/uca1400|versioning|period/i.test(sql)) return;
  const t = tokenize(sql, target);
  for (let i = 0; i < t.length; i++) {
    const word = t[i].text.toUpperCase();
    if (word === "COLLATE") {
      const next = t[i + 1]?.text === "=" ? i + 2 : i + 1;
      if (/^[`'"]?(?:utf8(?:mb[34])?_)?uca1400_/i.test(t[next]?.text))
        throw Error(
          "MariaDB UCA 14.0 collation is unavailable on MySQL. Choose a supported collation and verify ordering and uniqueness.",
        );
    }
    if (
      (word === "PERIOD" && t[i + 1]?.text.toUpperCase() === "FOR") ||
      (word === "SYSTEM" && t[i + 1]?.text.toUpperCase() === "VERSIONING")
    )
      throw Error(
        "MariaDB temporal tables require a separate history design on MySQL. Cannot preserve PERIOD or SYSTEM VERSIONING.",
      );
  }
}

// Seed rows in a source dump describe existing data. Never emit them, or
// allow expressions, queries, ON CONFLICT, RETURNING, or target-side DML.
export function withoutSeedRows(
  sql: string,
  target: Target,
  seeds?: SchemaObject[],
) {
  const tokens = tokenize(sql, target);
  let start = 0,
    from = 0,
    out = "";
  for (let i = 0; i <= tokens.length; i++) {
    if (i < tokens.length && tokens[i].text !== ";") continue;
    const t = tokens.slice(start, i);
    start = i + 1;
    if (t[0]?.text.toUpperCase() !== "INSERT") continue;
    let j = 1;
    function eat(s: string) {
      if (t[j]?.text.toUpperCase() !== s) return false;
      j++;
      return true;
    }
    function need(ok: boolean) {
      if (!ok)
        throw Error(
          "Only literal source INSERT INTO ... VALUES rows can be ignored",
        );
    }
    function identifier() {
      const part = t[j++];
      need(["word", "identifier"].includes(part?.kind));
      return part.kind === "word"
        ? part.text.toLowerCase()
        : part.text.slice(1, -1).replaceAll('""', '"');
    }
    need(eat("INTO"));
    const table = [identifier()];
    if (eat(".")) table.push(identifier());
    if (eat("(")) {
      do {
        identifier();
      } while (eat(","));
      need(eat(")"));
    }
    need(eat("VALUES"));
    let rowCount = 0;
    do {
      rowCount++;
      need(eat("("));
      do {
        const v = t[j++];
        need(
          v?.kind === "string" ||
            v?.kind === "number" ||
            /^(null|true|false)$/i.test(v?.text),
        );
      } while (eat(","));
      need(eat(")"));
    } while (eat(","));
    need(j === t.length);
    seeds?.push({
      object: "seed",
      table,
      name: table,
      sql:
        "INSERT INTO " +
        table.map((n) => '"' + n.replaceAll('"', '""') + '"').join(".") +
        " VALUES (…)",
      rowCount,
    });
    out += sql.slice(from, t[0].start.offset);
    from = t[j - 1].end.offset;
  }
  return out + sql.slice(from);
}
