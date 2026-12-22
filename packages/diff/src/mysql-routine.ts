import { MigrationReviewError } from "./review-error.js";
import {
  buildSchema,
  parse,
  parseExpression,
  type Schema,
  type SchemaObject,
  type Target,
} from "sql-ddl-kit";
import { getPrepared } from "./prepared.js";
import type { SchemaInput } from "./analysis.js";
import type { DeploymentOptions } from "./deployment.js";

// Deliberately small grammar. Delimiters are client directives, never server SQL.
// Every captured identifier is restricted to an ASCII allowlist. No comments,
// calls, string literals, or alternate statements are allowed inside the block.
const block =
  /^DELIMITER[ \t]+\/\/[ \t]*\r?\nCREATE[ \t]+DEFINER[ \t]*=[ \t]*`([A-Za-z0-9_.-]{1,32})`@`([A-Za-z0-9_.%-]{1,255})`[ \t]+FUNCTION[ \t]+`([A-Za-z_][A-Za-z0-9_]{0,63})`[ \t]*\([ \t\r\n]*([A-Za-z_][A-Za-z0-9_]{0,63})[ \t]+INT[ \t]*,[ \t\r\n]*([A-Za-z_][A-Za-z0-9_]{0,63})[ \t]+INT[ \t]*\)[ \t]+RETURNS[ \t]+INT(\(\d{1,2}\))?[ \t\r\n]+DETERMINISTIC[ \t\r\n]+(BEGIN[ \t\r\n]+RETURN[ \t]+([A-Za-z_][A-Za-z0-9_]{0,63}[ \t]*[+*-][ \t]*[A-Za-z_][A-Za-z0-9_]{0,63})[ \t]*;[ \t\r\n]+END)\/\/[ \t]*\r?\nDELIMITER[ \t]+;[ \t]*(?:\r?\n|$)/im;

const delimiter = /^DELIMITER[ \t]/im;

function extract(desired: string, target: Target) {
  const match = block.exec(desired);
  if (!match)
    throw Error(
      "Only a single additive MySQL arithmetic function is supported",
    );
  const [statement, user, host, name, a, b, width, body, expression] = match;
  const prefix = desired.slice(0, match.index);
  const suffix = desired.slice(match.index + statement.length);
  // Delimiters must occur between complete, unchanged table statements.
  if (
    (prefix.trim() && !prefix.trimEnd().endsWith(";")) ||
    [...parse(prefix, target), ...parse(suffix, target)].some(
      (s) => s.kind !== "CreateTable",
    )
  )
    throw Error("MySQL function addition requires unchanged table definitions");
  const tree = parseExpression(expression, target);
  const args = [a.toLowerCase(), b.toLowerCase()];
  if (
    args[0] === args[1] ||
    tree.kind !== "Binary" ||
    [tree.left, tree.right].some(
      (x) => x.kind !== "Reference" || !args.includes(x.name[0].toLowerCase()),
    )
  )
    throw Error("MySQL RETURN must use declared integer parameters");
  // MySQL stores argument whitespace verbatim in SHOW CREATE FUNCTION.
  const parameters = statement.slice(
    statement.indexOf("("),
    statement.indexOf(")") + 1,
  );
  const sql =
    "CREATE DEFINER=`" +
    user +
    "`@`" +
    host +
    "` FUNCTION `" +
    name +
    "`" +
    parameters +
    " RETURNS INT" +
    (width ?? "") +
    " DETERMINISTIC " +
    body +
    ";";
  return {
    base: prefix + suffix.replace(/^\r?\n/, ""),
    user,
    host,
    name,
    sql,
    parameters: [a, b].map((name) => ({ name, dataType: "INT" })),
    returns: "INT" + (width ?? ""),
    expression: tree,
  };
}

// Keep the parsed definition private to each prepared model. Authorization is
// always checked at comparison time, even if the model has been reused.
const prepared = new WeakMap<Schema, ReturnType<typeof extract>>();

export function prepareMysqlRoutine(
  sql: string,
  target: Target,
): { schema: Schema; objects: SchemaObject[] } | undefined {
  if (target.dialect !== "mysql" || !delimiter.test(sql)) return;
  const routine = extract(sql, target);
  const schema = buildSchema(routine.base, target);
  prepared.set(schema, routine);
  return {
    schema,
    objects: [
      {
        object: "function",
        name: [routine.name],
        table: [],
        sql: routine.sql,
        definer: { user: routine.user, host: routine.host },
        parameters: routine.parameters,
        returns: routine.returns,
        expression: routine.expression,
      },
    ],
  };
}

export function mysqlRoutineDiff(
  source: SchemaInput,
  desired: SchemaInput,
  target: Target,
  options: DeploymentOptions,
) {
  if (target.dialect !== "mysql") return;
  if (typeof desired !== "string" || !delimiter.test(desired)) {
    if (typeof source === "string" && delimiter.test(source))
      throw new MigrationReviewError("Removing a MySQL routine");
    return;
  }
  const approved = options.mysqlDefiner;
  if (!approved) throw Error("MySQL routine requires an explicit mysqlDefiner");
  if (
    typeof source !== "string" ||
    Object.keys(options).some((k) => k !== "mysqlDefiner")
  )
    throw Error(
      "Only a single additive MySQL arithmetic function is supported",
    );
  const model = getPrepared(desired, options);
  const { base, user, host, name, sql } =
    (model && prepared.get(model)) ?? extract(desired, target);
  if (user !== approved.user || host !== approved.host)
    throw Error("MySQL DEFINER does not match mysqlDefiner");
  if (source.trim() === desired.trim())
    return {
      identical: true,
      sql: "",
      risk: { level: null, changes: [] },
      rollbackSQL: "",
    };
  if (source.trim() !== base.trim())
    throw Error("MySQL function addition requires unchanged table definitions");
  return {
    identical: false,
    sql,
    risk: {
      level: "critical" as const,
      changes: [
        {
          object: "function" as const,
          name: [name],
          table: [] as string[],
          kind: "add" as const,
          level: "critical" as const,
          reasons: [
            "SQL SECURITY DEFINER executes as " +
              user +
              "@" +
              host +
              ". Verify the account and EXECUTE grants.",
          ],
          algorithm: null,
          table_locks: null,
        },
      ],
    },
    rollbackSQL: null,
    rollbackReason:
      "Review routine grants and dependencies before removing a definer function.",
  };
}
