import { mysqlType } from "./mysql-types.js";
import type { Stream } from "../parser/stream.js";
export const mysql = {
  renameTable: true,
  dropIndexOn: true,
  conditionalDatabase: true,
  modifyColumn: true,
  multipleTruncate: false,
  indexConditions: false,
  fulltextIndex: true,
  spatialIndex: true,
  postgresExtensions: false,
  arrayCast: true,
  indexMethods: false,
  partialIndex: false,
  enumTypes: false,
  alterColumnType: false,
  distinctFrom: false,
  inlineIndexes: true,
  columnAttributes: true,
  strictColumnConstraints: false,
  domains: false,
  sequences: false,
  versions: ["8.4", "9.7", "26.7", "26.10"] as const,
  identifierQuote: "`",
  normalizeIdentifier: (text: string) => text,
  nestedComments: false,
  dashCommentWithoutSpace: false,
  dollarStrings: false,
  escapeStrings: false,
  typeCasts: false,
  optionalReferenceColumns: false,
  identity: false,
  alterIfExists: false,
  dropColumnBehavior: false,
  optionalRenameColumn: false,
  shortTemp: false,
  emptyTable: false,
  hashComments: true,
  executableComments: true,
  backslashEscapes: true,
  uniqueKey: true,
  autoIncrement: true,
  shorthandGenerated: true,
  dropTemporary: true,
  readType: mysqlType,
  tableOptions(input: Stream): Record<string, string> {
    const options: Record<string, string> = {};
    while (input.peek() && !input.is(";") && !input.is("PARTITION")) {
      const { name, value } = mysqlTableOption(input);
      options[name] = value;
    }
    return options;
  },
};

export function mysqlTableOption({
  eat,
  need,
  peek,
  fail,
  take,
  is,
  identifier,
}: Stream) {
  const defaultPrefix = eat("DEFAULT");
  if (defaultPrefix && !["CHARACTER", "CHARSET", "COLLATE"].some(is))
    fail("Expected character set or collation");
  if (eat("KEY_BLOCK_SIZE")) {
    eat("=");
    if (!/^\d+$/.test(peek()?.text ?? ""))
      fail("Expected unsigned integer for KEY_BLOCK_SIZE");
    return { name: "KEY_BLOCK_SIZE", value: take().text };
  }
  if (eat("AUTO_INCREMENT")) {
    eat("=");
    if (!/^\d+$/.test(peek()?.text ?? ""))
      fail("Expected auto-increment value");
    return { name: "AUTO_INCREMENT", value: take().text };
  }
  if (is("CHECKSUM") || is("DELAY_KEY_WRITE")) {
    const name = take().text.toUpperCase();
    eat("=");
    if (!/^[01]$/.test(peek()?.text ?? ""))
      fail("Expected boolean table option");
    return { name, value: take().text };
  }
  if (eat("AUTOEXTEND_SIZE")) {
    eat("=");
    if (!/^\d+$/.test(peek()?.text ?? "")) fail("Expected autoextend size");
    let value = take().text;
    if (/^[KMG]$/i.test(peek()?.text ?? "")) value += take().text;
    return { name: "AUTOEXTEND_SIZE", value };
  }
  let name: string;
  if (eat("CHARACTER")) {
    need("SET");
    name = "CHARSET";
  } else {
    if (
      ![
        "ENGINE",
        "CHARSET",
        "COLLATE",
        "COMMENT",
        "ROW_FORMAT",
        "TABLESPACE",
        "COMPRESSION",
      ].some(is)
    )
      fail("Unsupported table option");
    name = take().text.toUpperCase();
  }
  eat("=");
  if (peek()?.kind === "string") return { name, value: take().text };
  if (name === "COMMENT") fail("Expected comment string");
  const value = identifier();
  if (!/^[a-zA-Z0-9_]+$/.test(value)) fail("Invalid table option value");
  return { name, value };
}
