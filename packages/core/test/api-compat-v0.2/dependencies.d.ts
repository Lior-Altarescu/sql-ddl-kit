import type { CreateTable, CreateIndex, CreateView } from "./ast.js";
import type { Expression } from "./parser/expression.js";
import type { JsonPath, DynamicJsonPath } from "./json-path.js";
export declare function children(e: Expression): Expression[];
export type DependencyNode = {
    id: number;
    table: string[];
    name: string;
} & ({
    kind: "Column" | "Index" | "Call" | "Check" | "PrimaryKey" | "Unique" | "ForeignKey" | "PartitionKey" | "View";
} | {
    kind: "JsonPath";
    path: JsonPath;
} | {
    kind: "DynamicJsonPath";
    path: DynamicJsonPath;
});
export declare function buildDependencies(tables: CreateTable[], indexes: CreateIndex[], implicit: {
    table: string[];
    name: string;
    columns: string[];
}[], views: Iterable<CreateView>): {
    nodes: DependencyNode[];
    edges: {
        from: number;
        to: number;
    }[];
    column(table: string | string[], name: string): DependencyNode | undefined;
    dependentsOf: (id: number) => DependencyNode[];
    dependenciesOf: (id: number) => DependencyNode[];
};
