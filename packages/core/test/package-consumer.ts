import {
  generate,
  parse,
  validateSchema,
  type Statement,
  type Target,
} from "sql-ddl-kit";

const cases: [Target, string][] = [
  [
    { dialect: "mysql", version: "26.10" },
    `CREATE TABLE documents (
      id INT AUTO_INCREMENT PRIMARY KEY,
      metadata JSON NOT NULL,
      path_sha CHAR(64) GENERATED ALWAYS AS (
        SHA2(LOWER(metadata ->> '$.path'), 256)
      ) VIRTUAL,
      INDEX idx_path_sha (path_sha)
    )`,
  ],
  [
    { dialect: "postgresql", extensions: ["vector"] },
    "CREATE TABLE docs (id bigint PRIMARY KEY, embedding vector(3))",
  ],
];

cases.push([{ dialect: "mysql", version: "8.4" }, cases[0]![1]]);
for (const [target, ddl] of cases) {
  const ast: Statement[] = parse(ddl, target);
  const sql: string = generate(ast, target);
  if (ast.length !== 1 || validateSchema(sql, target).valid !== true)
    throw new Error(`Failed ${target.dialect} round trip: ${sql}`);
}
