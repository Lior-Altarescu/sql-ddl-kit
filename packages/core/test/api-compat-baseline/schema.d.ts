import { type DependencyNode } from "./dependencies.js";
import type { SetSession, CreateDomain, CreateSequence, CreateView, CreateTable, CreateIndex, Constraint, CreateEnum } from "./ast.js";
import type { Target } from "./dialects/index.js";
export interface DependencyGraph {
    nodes: DependencyNode[];
    edges: {
        from: number;
        to: number;
    }[];
    column(table: string | string[], name: string): DependencyNode | undefined;
    dependentsOf(id: number): DependencyNode[];
    dependenciesOf(id: number): DependencyNode[];
}
export interface Schema {
    dependencyGraph: DependencyGraph;
    namespaces: string[];
    sessionChanges: SetSession[];
    extensions: string[];
    domains: CreateDomain[];
    views: CreateView[];
    sequences: CreateSequence[];
    tables: CreateTable[];
    indexes: CreateIndex[];
    implicitIndexes: {
        table: string[];
        name: string;
        columns: string[];
    }[];
    relationships: (Extract<Constraint, {
        kind: "ForeignKey";
    }> & {
        from: string[];
    })[];
    types: CreateEnum[];
    getTable(name: string | string[]): CreateTable | undefined;
}
export declare function buildSchema(sql: string, target: Target): Schema;
