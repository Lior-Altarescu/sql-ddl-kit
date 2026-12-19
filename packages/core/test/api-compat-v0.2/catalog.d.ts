import { type PostgresTarget } from "./dialects/index.js";
import { type PostgresPlugin } from "./dialects/settings.js";
export interface PostgresManifest {
    format: "postgres-catalog/v1";
    serverVersionNum: number;
    encoding: string;
    standardConformingStrings: boolean;
    databaseCollation: string;
    searchPath: string[];
    collations: {
        schema: string;
        name: string;
        encoding: string;
        deterministic: boolean;
        visible: boolean;
    }[];
    types?: import("./dialects/settings.js").ExtensionType[];
    extensions: (PostgresPlugin & {
        version: string;
    })[];
}
export declare const postgresCatalogSQL: string;
export interface PostgresCatalogClient {
    query(sql: string): Promise<{
        rows: {
            manifest: unknown;
        }[];
    }>;
}
export declare function discoverPostgresCatalog(client: PostgresCatalogClient): Promise<PostgresManifest>;
export declare function postgresTarget(data: unknown): PostgresTarget;
