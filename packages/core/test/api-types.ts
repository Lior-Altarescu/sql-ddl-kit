import {
  buildSchema,
  checkDomainValue,
  discoverPostgresCatalog,
  generate,
  getCollations,
  getExtensionTypes,
  getFunctions,
  inferExpression,
  parse,
  parseExpression,
  postgresCatalogSQL,
  postgresTarget,
  validateSchema,
  type DependencyGraph,
  type Domain,
  type DomainCheckResult,
  type InferenceResult,
  type MysqlTarget,
  type PostgresCatalogClient,
  type PostgresManifest,
  type PostgresTarget,
  type Schema,
  type Statement,
  type ValidationResult,
} from "sql-ddl-kit";

const mysql = { dialect: "mysql", version: "26.10" } satisfies MysqlTarget;
const pg = { dialect: "postgresql", version: "19" } satisfies PostgresTarget;

export async function consume(
  sql: string,
  client: PostgresCatalogClient,
  domain: Domain,
) {
  const statements: Statement[] = parse(sql, mysql);
  const first = statements[0];
  if (first?.kind === "CreateTable") first.columns.map((column) => column.name);
  const schema: Schema = buildSchema(generate(statements, mysql), mysql);
  const graph: DependencyGraph = schema.dependencyGraph;
  const result: ValidationResult = validateSchema(sql, mysql);
  const valid: boolean | null = result.valid;
  const inferred: InferenceResult = inferExpression(
    parseExpression("42", pg),
    pg,
  );
  const manifest: PostgresManifest = await discoverPostgresCatalog(client);
  const offline: PostgresTarget = postgresTarget(manifest);
  const visible: boolean | undefined = getCollations(offline)[0]?.visible;
  const charset: string | undefined = getCollations(mysql)[0]?.charset;
  const extension: string | undefined = getExtensionTypes(pg)[0]?.extension;
  const check: DomainCheckResult = checkDomainValue(domain, null);
  const query: typeof postgresCatalogSQL = sql;
  return {
    graph,
    valid,
    inferred,
    visible,
    charset,
    extension,
    check,
    query,
    functions: getFunctions(mysql, "sha2"),
  };
}

export function rejectedCalls() {
  // @ts-expect-error SQL requires an explicit dialect.
  parse("CREATE TABLE t (id int)");
  // @ts-expect-error PostgreSQL versions cannot be used for MySQL.
  parse("", { dialect: "mysql", version: "19" });
  // @ts-expect-error PostgreSQL has no MySQL sqlMode option.
  parse("", { dialect: "postgresql", sqlMode: "ANSI_QUOTES" });
  // @ts-expect-error Extension type discovery requires a PostgreSQL target.
  getExtensionTypes(mysql);
  // @ts-expect-error Unknown validation outcomes must be handled.
  const valid: boolean = validateSchema("", mysql).valid;
  return valid;
}
