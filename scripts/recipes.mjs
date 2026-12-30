const mysql = 'const target = { dialect: "mysql", version: "8.4" };';
const pg = 'const target = { dialect: "postgresql", version: "18" };';
const pair = `const before = "CREATE TABLE books (id INT PRIMARY KEY);";
const after = "CREATE TABLE books (id INT PRIMARY KEY, price INT);";`;
const diff = 'import { diffSchemas } from "sql-ddl-kit-diff";';
const schema = 'import { buildSchema } from "sql-ddl-kit";';
const core = "npm install sql-ddl-kit";
const compare = core + " sql-ddl-kit-diff";
const run = " Save the code as example.mjs and run node example.mjs.";
export const articles = [
  {
    slug: "parse-mysql-create-table",
    tool: 2,
    title: "How to parse MySQL CREATE TABLE in TypeScript",
    desc: "Extract statement kinds and table names from a MySQL migration before building a schema inventory.",
    heading: "Read the input in statement order",
    intro:
      "A file can mix table creation with later edits. Narrow each statement by kind before reading fields that belong to CREATE TABLE. Save this as parse.mts and run npx tsx parse.mts.",
    install: core + "\nnpm install -D tsx typescript",
    code: `import { parse } from "sql-ddl-kit";
const sql = "CREATE TABLE books (id INT); ALTER TABLE books ADD price INT;";
for (const statement of parse(sql, { dialect: "mysql", version: "8.4" })) {
  if (statement.kind === "CreateTable") console.log(statement.name.join("."));
  else console.log(statement.kind);
}`,
    output: "books\nAlterTable",
    review:
      'The CREATE statement describes the first version of books. To include price in a column inventory, pass the entire file to buildSchema and read getTable("books").columns.',
  },
  {
    slug: "sql-to-json-schema",
    tool: 0,
    title: "How to convert SQL to JSON Schema without a database",
    desc: "Model a nullable price in a complete database row and distinguish a missing key from an explicit null.",
    heading: "Check presence and nullability separately",
    intro:
      "A book awaiting pricing still has a price field when the database returns a full row. Inspect both the required list and the property type before validating API responses." +
      run,
    install: core + " sql-ddl-kit-json-schema",
    code: `import { generateJsonSchema } from "sql-ddl-kit-json-schema";
${mysql}
const sql = "CREATE TABLE books (id INT PRIMARY KEY, price INT);";
const row = generateJsonSchema(sql, target).schemas.books;
console.log(JSON.stringify(row.required));
console.log(JSON.stringify(row.properties.price.type));`,
    output: '["id","price"]\n["integer","null"]',
    review:
      "A row with id 7 and price null satisfies these two checks. Omitting price fails the required check. Design a separate input schema for PATCH requests where omission means leave the stored value unchanged.",
  },
  {
    slug: "compare-postgresql-schemas",
    tool: 1,
    title: "How to compare two PostgreSQL schemas in Node.js",
    desc: "Compare two PostgreSQL snapshots and verify that comparing the same snapshot twice yields no changes.",
    heading: "Establish a baseline",
    intro:
      "Export the same set of tables on both sides. In this small fixture, the desired definition adds a nullable price column. The second comparison is a control for your script." +
      run,
    install: compare,
    code: `${diff}
${pg}
${pair}
console.log(diffSchemas(before, after, target).sql);
console.log(diffSchemas(after, after, target).identical);`,
    output: 'ALTER TABLE "books" ADD COLUMN "price" INT;\ntrue',
    review:
      "A table missing from one partial export can look like an intentional deletion. Check schema names and export filters before drawing conclusions. Matching definitions say nothing about row contents.",
  },
  {
    slug: "migration-check-github-actions",
    tool: 4,
    title: "How to detect dangerous SQL migrations in GitHub Actions",
    desc: "Fail a pull request check when a proposed schema removes a column, without granting CI a production connection.",
    heading: "Make a destructive change fail CI",
    intro:
      "Commit the dependencies and lockfile. Save the following script as check.mjs and run node check.mjs. The fixture deliberately removes price and should exit with status 1.",
    install: compare,
    code: `${diff}
${mysql}
${pair}
const plan = diffSchemas(after, before, target);
console.log(plan.risk.level);
if (plan.risk.level === "critical" ||
    plan.risk.changes.some(c => c.kind === "drop")) process.exitCode = 1;`,
    output: "critical",
    review:
      "For a real check replace the fixture with readFileSync from node:fs. Read the base revision as the first argument and the proposed revision as the second. Keep the policy under review. A passing check cannot predict lock duration or prove a migration safe.",
    extra: `<h2>Run on pull requests</h2><p>Commit this as .github/workflows/schema.yml. Store a complete schema.sql in both revisions. Remove the two fixture constants and use readFileSync("base.sql", "utf8") and readFileSync("schema.sql", "utf8") in that order.</p><pre>name: Schema review
on: pull_request
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: npm ci --ignore-scripts
      - run: git show "$BASE:./schema.sql" &gt; base.sql
        env:
          BASE: \${{ github.event.pull_request.base.sha }}
      - run: node check.mjs</pre>`,
  },
  {
    slug: "generate-alter-table",
    tool: 1,
    title: "Generate ALTER TABLE from two MySQL definitions",
    desc: "Turn a proposed column addition into a reviewable MySQL statement and check the direction of the change.",
    heading: "Compare the old table to the new table",
    intro:
      "A migration generator needs two snapshots. If you have two files, read each as UTF-8 and keep the current schema first. Reverse them once in a test to see why direction matters." +
      run,
    install: compare,
    code: `${diff}
${mysql}
${pair}
console.log(diffSchemas(before, after, target).sql);
console.log(diffSchemas(after, before, target).risk.level);`,
    output: "ALTER TABLE \`books\` ADD COLUMN \`price\` INT;\ncritical",
    review:
      "Reversing the arguments now proposes losing price data. Treat generated SQL as a review artifact and rehearse the forward plan on representative data. A reverse diff cannot recover dropped values.",
  },
  {
    slug: "extract-foreign-keys",
    tool: 6,
    title: "Extract foreign keys from SQL files with JavaScript",
    desc: "List named foreign keys and their source and referenced columns from an offline dependency graph.",
    heading: "Follow incoming edges to the constraint",
    intro:
      "A child table can reference a parent that appears earlier in the same file. Build both together so the graph can resolve the parent key." +
      run,
    install: core,
    code: `${schema}
${mysql}
const sql = \`CREATE TABLE books (id INT PRIMARY KEY);
CREATE TABLE sales (book INT,
  CONSTRAINT fk_book FOREIGN KEY(book) REFERENCES books(id));\`;
const g = buildSchema(sql, target).dependencyGraph;
for (const fk of g.nodes.filter(n => n.kind === "ForeignKey")) {
  const ids = new Set(g.edges.filter(e => e.to === fk.id).map(e => e.from));
  const inputs = g.nodes.filter(n => ids.has(n.id))
    .map(n => [...n.table, n.name].join("."));
  console.log(fk.name, inputs.sort().join(", "));
}`,
    output: "fk_book books.id, sales.book",
    review:
      "Filtering by kind matters because an automatically created index may share the constraint name. A sorted list shows dependencies. Use the original constraint to preserve column pairing in composite keys.",
  },
  {
    slug: "replay-sql-migrations",
    tool: 3,
    title: "Build a database schema from migration files",
    desc: "Replay PostgreSQL DDL in deployment order and inspect the final columns without running a database.",
    heading: "Keep the migration order explicit",
    intro:
      'Use an ordered manifest when filenames have unpadded numbers. For real files, map each entry to readFileSync(path, "utf8") from node:fs. Keep statement terminators in the source.' +
      run,
    install: core,
    code: `${schema}
${pg}
const migrations = [
  "CREATE TABLE books (id INT PRIMARY KEY);",
  "ALTER TABLE books ADD COLUMN price INT;",
  "ALTER TABLE books RENAME COLUMN price TO cents;"
];
const db = buildSchema(migrations.join("\\n"), target);
console.log(db.getTable("books").columns.map(c => c.name).join(", "));`,
    output: "id, cents",
    review:
      "The rename depends on the addition. Reversing those files can invalidate the replay. Start with a baseline if the migration history begins after the first deployment. Check unsupported statements separately.",
  },
  {
    slug: "breaking-database-changes",
    tool: 4,
    title: "Detect breaking database changes before deployment",
    desc: "Check a proposed PostgreSQL schema against the column names used by an older application release.",
    heading: "Turn a reader query into a small contract",
    intro:
      "During a rolling deployment an old process may still select price after a new process starts writing cents. Test for the names that the old reader actually needs." +
      run,
    install: core,
    code: `${schema}
${pg}
const desired = "CREATE TABLE books (id INT PRIMARY KEY, cents INT);";
const columns = buildSchema(desired, target).getTable("books").columns;
const names = new Set(columns.map(c => c.name));
console.log(["id", "price"].filter(name => !names.has(name)).join(", "));`,
    output: "price",
    review:
      "Add cents first, backfill it and migrate readers while keeping the old column in sync. Remove price only after the old readers retire. Add separate checks for type changes, nullability and write compatibility.",
  },
  {
    slug: "node-sql-parser-comparison",
    tool: 2,
    title: "SQL DDL Kit vs node-sql-parser for schema analysis",
    desc: "Compare a statement tree with a replayed table using the same two MySQL statements in both libraries.",
    heading: "Ask two questions of one file",
    intro:
      "Which statements did the author write, and which columns exist after the last one? This example uses node-sql-parser 5.4.0 with its MySQL default and SQL DDL Kit with MySQL 8.4." +
      run,
    install: core + " node-sql-parser@5.4.0",
    code: `import parser from "node-sql-parser";
import { parse, buildSchema } from "sql-ddl-kit";
${mysql}
const sql = "CREATE TABLE books (id INT); ALTER TABLE books ADD COLUMN price INT;";
console.log(new parser.Parser().astify(sql).map(s => s.type).join(", "));
console.log(parse(sql, target).map(s => s.kind).join(", "));
console.log(buildSchema(sql, target).getTable("books").columns.map(c => c.name).join(", "));`,
    output: "create, alter\nCreateTable, AlterTable\nid, price",
    review:
      "For a linter already consuming node-sql-parser trees, keeping its existing visitors avoids a migration. For a final column inventory, buildSchema handles the replay in this example. This fixture measures neither speed nor overall grammar coverage.",
    extra:
      '<p><a href="https://www.npmjs.com/package/node-sql-parser/v/5.4.0">node-sql-parser 5.4.0 on npm</a></p>',
  },
  {
    slug: "mysql-generated-column-dependencies",
    tool: 5,
    title: "Trace MySQL generated column dependencies",
    desc: "Find the index affected by a change to a source column even when the index never mentions that column.",
    heading: "Trace price through a stored calculation",
    intro:
      "A search for price inside an index definition misses by_total. Walk downstream from the price column to find the generated expression and its consumers." +
      run,
    install: core,
    code: `${schema}
${mysql}
const sql = \`CREATE TABLE sales (
  qty INT, price INT,
  total INT GENERATED ALWAYS AS (qty * price) STORED,
  INDEX by_total (total)
);\`;
const g = buildSchema(sql, target).dependencyGraph;
const price = g.column("sales", "price");
console.log(g.dependentsOf(price.id).map(n => n.name).join(", "));`,
    output: "total, by_total",
    review:
      "Review the range of total before increasing the size of price. A traversal can return nodes from multiple branches. Inspect direct edges to confirm each link, especially when several indexes share a source.",
  },
  {
    heading: "Check a dialect and version together",
    intro:
      "Save this as config.mts. Run npx tsc --noEmit --module nodenext config.mts and then npx tsx config.mts.",
    install: "npm install -D sql-ddl-kit-types typescript tsx",
    code: `import type { DatabaseConfig } from "sql-ddl-kit-types";
const target = { dialect: "postgresql", version: "18" } satisfies DatabaseConfig;
console.log(target.dialect, target.version);`,
    output: "postgresql 18",
    review:
      "Try changing the version to 8.4 and repeat the type check. The declarations contain no runtime parser. Use sql-ddl-kit to parse SQL.",
  },
];
