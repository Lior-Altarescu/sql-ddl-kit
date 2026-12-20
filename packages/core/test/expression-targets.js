import { mysql } from "../dist/dialects/mysql.js";
import { postgresql } from "../dist/dialects/postgresql.js";

// Include every supported release as the dialect registries evolve.
export const expressionTargets = [
  ...mysql.versions.map((version) => ({ dialect: "mysql", version })),
  ...postgresql.versions.map((version) => ({ dialect: "postgresql", version })),
];
