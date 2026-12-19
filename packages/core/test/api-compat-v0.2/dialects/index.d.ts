import { type PostgresSettings, type MysqlSettings, type PostgresPlugin } from "./settings.js";
declare const dialects: {
    mysql: {
        renameTable: boolean;
        dropIndexOn: boolean;
        conditionalDatabase: boolean;
        modifyColumn: boolean;
        multipleTruncate: boolean;
        indexConditions: boolean;
        fulltextIndex: boolean;
        spatialIndex: boolean;
        postgresExtensions: boolean;
        arrayCast: boolean;
        indexMethods: boolean;
        partialIndex: boolean;
        enumTypes: boolean;
        alterColumnType: boolean;
        distinctFrom: boolean;
        inlineIndexes: boolean;
        columnAttributes: boolean;
        strictColumnConstraints: boolean;
        domains: boolean;
        sequences: boolean;
        versions: readonly ["9.7", "26.7", "26.10"];
        identifierQuote: string;
        normalizeIdentifier: (text: string) => string;
        nestedComments: boolean;
        dashCommentWithoutSpace: boolean;
        dollarStrings: boolean;
        escapeStrings: boolean;
        typeCasts: boolean;
        optionalReferenceColumns: boolean;
        identity: boolean;
        alterIfExists: boolean;
        dropColumnBehavior: boolean;
        optionalRenameColumn: boolean;
        shortTemp: boolean;
        emptyTable: boolean;
        hashComments: boolean;
        executableComments: boolean;
        backslashEscapes: boolean;
        uniqueKey: boolean;
        autoIncrement: boolean;
        shorthandGenerated: boolean;
        dropTemporary: boolean;
        readType: typeof import("./mysql-types.js").mysqlType;
        tableOptions(input: import("../parser/stream.js").Stream): Record<string, string>;
    };
    postgresql: {
        renameTable: boolean;
        dropIndexOn: boolean;
        conditionalDatabase: boolean;
        modifyColumn: boolean;
        multipleTruncate: boolean;
        indexConditions: boolean;
        fulltextIndex: boolean;
        spatialIndex: boolean;
        postgresExtensions: boolean;
        arrayCast: boolean;
        indexMethods: boolean;
        partialIndex: boolean;
        enumTypes: boolean;
        alterColumnType: boolean;
        distinctFrom: boolean;
        inlineIndexes: boolean;
        columnAttributes: boolean;
        strictColumnConstraints: boolean;
        domains: boolean;
        sequences: boolean;
        versions: readonly ["18", "19"];
        identifierQuote: string;
        normalizeIdentifier: (text: string) => string;
        nestedComments: boolean;
        dashCommentWithoutSpace: boolean;
        dollarStrings: boolean;
        escapeStrings: boolean;
        typeCasts: boolean;
        optionalReferenceColumns: boolean;
        identity: boolean;
        alterIfExists: boolean;
        dropColumnBehavior: boolean;
        optionalRenameColumn: boolean;
        shortTemp: boolean;
        emptyTable: boolean;
        hashComments: boolean;
        executableComments: boolean;
        backslashEscapes: boolean;
        uniqueKey: boolean;
        autoIncrement: boolean;
        shorthandGenerated: boolean;
        dropTemporary: boolean;
        readType: typeof import("./postgresql-types.js").postgresType;
        tableOptions(_stream: import("../parser/stream.js").Stream): Record<string, string>;
    };
};
type SqlLimits = {
    /** Maximum input length in UTF-16 code units, including whitespace and comments. */
    maxInputLength?: number;
    /** Maximum number of SQL tokens across the input, excluding comments and whitespace. */
    maxTokens?: number;
};
export type Dialect = (typeof dialects)[keyof typeof dialects] & SqlLimits & {
    version: string;
    modes: Set<string>;
    discovered: boolean;
    catalogTypes: readonly import("./settings.js").ExtensionType[];
    plugins: readonly PostgresPlugin[];
    standardConformingStrings: boolean;
    extensions: Map<string, string | undefined>;
};
export type Target = {
    [K in keyof typeof dialects]: {
        dialect: K;
        version?: (typeof dialects)[K]["versions"][number];
    } & SqlLimits & (K extends "postgresql" ? PostgresSettings : MysqlSettings);
}[keyof typeof dialects];
export declare function resolveDialect(target: Target): Dialect;
export type MysqlTarget = Extract<Target, {
    dialect: "mysql";
}>;
export type PostgresTarget = Extract<Target, {
    dialect: "postgresql";
}>;
export interface MysqlCollation {
    name: string;
    charset: string;
    maxBytes: number;
    pad: string;
}
export interface PostgresCollation {
    name: string;
    encoding: string | undefined;
    /** These properties are available when using a discovered catalog. */
    schema?: string;
    visible?: boolean;
    deterministic?: boolean;
}
export type RegisteredExtensionType = import("./settings.js").ExtensionType & {
    extension: string;
};
export declare function getExtensionTypes(target: PostgresTarget): RegisteredExtensionType[];
export declare function getCollations(target: MysqlTarget): MysqlCollation[];
export declare function getCollations(target: PostgresTarget): PostgresCollation[];
export declare function getCollations(target: Target): MysqlCollation[] | PostgresCollation[];
export {};
