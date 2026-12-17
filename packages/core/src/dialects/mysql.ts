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
  versions: ["9.7", "26.7", "26.10"] as const,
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
  tableOptions({
    is,
    peek,
    eat,
    need,
    identifier,
    fail,
    take,
  }: Stream): Record<string, string> {
    const options: Record<string, string> = {};
    while (peek() && !is(";") && !is("PARTITION")) {
      eat("DEFAULT");
      if (eat("AUTO_INCREMENT")) {
        eat("=");
        if (!/^\d+$/.test(peek()?.text ?? ""))
          fail("Expected auto-increment value");
        options.AUTO_INCREMENT = take().text;
        continue;
      }
      if (eat("CHARACTER")) {
        need("SET");
        eat("=");
        options.CHARSET = identifier();
        continue;
      }
      if (!["ENGINE", "CHARSET", "COLLATE", "COMMENT", "ROW_FORMAT"].some(is))
        fail("Unsupported table option");
      const key = take().text.toUpperCase();
      eat("=");
      options[key] = peek()?.kind === "string" ? take().text : identifier();
    }

    return options;
  },
};
