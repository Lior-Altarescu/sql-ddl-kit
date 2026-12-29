import { callSQL } from "./parser/window.js";
import { querySQL } from "./parser/subquery.js";
import { jsonSQL } from "./parser/sql-json.js";
import { partitionSQL } from "./parser/partitions.js";
import type {
  IndexPart,
  Statement,
  Column,
  Constraint,
  DataType,
  AlterAction,
  DdlOptions,
} from "./ast.js";
import type { Expression } from "./parser/expression.js";
import { resolveDialect, type Target } from "./dialects/index.js";
export function generate(
  statements: readonly Statement[],
  target: Target,
): string {
  const d = resolveDialect(target),
    q = d.identifierQuote;
  const id = (name: string) => q + name.replaceAll(q, q + q) + q;
  const path = (names: string[]) => names.map(id).join(".");
  const keys = (names: string[]) => "(" + names.map(id).join(", ") + ")";
  const exists = (yes: boolean) => (yes ? " IF EXISTS" : "");
  const absent = (yes: boolean) => (yes ? " IF NOT EXISTS" : "");
  const opt = (v: string | null) => (v ? " " + v : "");
  const ddlOptions = (s: DdlOptions) => [
    ...(s.algorithm ? ["ALGORITHM=" + s.algorithm] : []),
    ...(s.lock ? ["LOCK=" + s.lock] : []),
  ];
  function type(t: DataType) {
    const args = t.arguments.length ? "(" + t.arguments.join(", ") + ")" : "";
    const mods = t.modifiers
      .filter((m) => !/^COLLATE /i.test(m))
      .map(opt)
      .join("");
    const collate = t.modifiers
      .filter((m) => /^COLLATE /i.test(m))
      .map(opt)
      .join("");
    const dims = t.dimensions.map((n) => "[" + n + "]").join("");
    return (
      t.name +
      (/^interval$/i.test(t.name) ? mods + args : args + mods) +
      dims +
      collate
    );
  }
  function expr(e: Expression): string {
    switch (e.kind) {
      case "Subquery":
        return querySQL(e, expr, id, type, d.postgresExtensions);
      case "Case":
        return (
          "CASE" +
          (e.subject ? " " + expr(e.subject) : "") +
          e.branches
            .map((b) => " WHEN " + expr(b.when) + " THEN " + expr(b.then))
            .join("") +
          (e.otherwise ? " ELSE " + expr(e.otherwise) : "") +
          " END"
        );
      case "Collate":
        return expr(e.operand) + " COLLATE " + path(e.collation);
      case "Subscript":
        if (e.slice && e.index.kind === "List") {
          const items = e.index.items.map(expr);
          const lower =
            e.slice === "both" || e.slice === "lower" ? items[0] : "";
          const upper =
            e.slice === "both" || e.slice === "upper" ? items.at(-1) : "";
          return expr(e.operand) + "[" + lower + ":" + upper + "]";
        }
        return expr(e.operand) + "[" + expr(e.index) + "]";
      case "Parameter":
      case "Literal":
        return e.text;
      case "Reference":
        return !e.quoted &&
          e.name.length === 1 &&
          /^(current_(date|time|timestamp|user)|localtime|localtimestamp|session_user|user|value)$/i.test(
            e.name[0],
          )
          ? e.name[0]
          : path(e.name);
      case "Call":
        if (e.sqlJson) return jsonSQL(e, expr, type, id);
        if (e.syntax === "groupingSets")
          return "GROUPING SETS (" + e.args.map(expr).join(", ") + ")";
        if (e.syntax === "position")
          return "POSITION(" + e.args.map(expr).join(" IN ") + ")";
        if (e.trimDirection)
          return (
            "TRIM(" +
            e.trimDirection +
            (e.args.length === 2 ? " " + expr(e.args[0]) : "") +
            " FROM " +
            expr(e.args.at(-1)!) +
            ")"
          );
        if (e.syntax === "overlay") {
          const [source, replacement, start, count] = e.args.map(expr);
          return (
            "OVERLAY(" +
            source +
            " PLACING " +
            replacement +
            " FROM " +
            start +
            (count ? " FOR " + count : "") +
            ")"
          );
        }
        if (e.usingCharset)
          return (
            "CONVERT(" + expr(e.args[0]) + " USING " + id(e.usingCharset) + ")"
          );
        if (e.extractField)
          return "EXTRACT(" + e.extractField + " FROM " + expr(e.args[0]) + ")";
        return (
          e.name
            .map((n) =>
              (d.identifierQuote === "`"
                ? /^[a-z_][a-z0-9_$]*$/i
                : /^[a-z_][a-z0-9_$]*$/
              ).test(n)
                ? n
                : id(n),
            )
            .join(".") +
          (e.aggregate
            ? callSQL(e.args, e.aggregate, expr, id)
            : "(" + e.args.map(expr).join(", ") + ")")
        );
      case "Unary":
        if (
          e.operator.startsWith("IS") ||
          e.operator === "NOTNULL" ||
          e.operator === "AT LOCAL"
        )
          return expr(e.operand) + " " + e.operator;
        if (e.operator.startsWith("INTERVAL "))
          return "INTERVAL " + expr(e.operand) + " " + e.operator.slice(9);
        return e.operator + " " + expr(e.operand);
      case "Binary":
        return (
          expr(e.left) +
          " " +
          e.operator +
          (e.quantifier ? " " + e.quantifier : "") +
          " " +
          (e.operator.includes("BETWEEN") && e.right.kind === "List"
            ? e.right.items.map(expr).join(" AND ")
            : expr(e.right)) +
          (e.escape ? " ESCAPE " + expr(e.escape) : "")
        );
      case "List":
      case "Group":
        return "(" + e.items.map(expr).join(", ") + ")";
      case "Array":
        return (e.nested ? "[" : "ARRAY[") + e.items.map(expr).join(", ") + "]";
      case "Cast":
        return (
          "CAST(" +
          expr(e.operand) +
          " AS " +
          type(e.dataType) +
          (e.array ? " ARRAY" : "") +
          ")"
        );
    }
  }
  function indexParts(parts: IndexPart[]) {
    return parts
      .map(
        (c) =>
          (c.name === null
            ? expr(c.expression)
            : id(c.name) + (c.prefix ? "(" + c.prefix + ")" : "")) +
          (c.operatorClass ? " " + path(c.operatorClass) : "") +
          opt(c.order) +
          (c.nulls ? " NULLS " + c.nulls : ""),
      )
      .join(", ");
  }
  function constraint(c: Constraint, inline = false): string {
    const prefix = c.name ? "CONSTRAINT " + id(c.name) + " " : "";
    function body(c: Constraint): string {
      switch (c.kind) {
        case "Index":
          return (
            (c.unique
              ? "UNIQUE "
              : c.fulltext
                ? "FULLTEXT "
                : c.spatial
                  ? "SPATIAL "
                  : "") +
            "INDEX " +
            (c.indexName ? id(c.indexName) + " " : "") +
            (c.parts ? "(" + indexParts(c.parts) + ")" : keys(c.columns)) +
            (c.mysqlBtree ? " USING BTREE" : "") +
            (c.indexComment ? " COMMENT " + c.indexComment : "") +
            (c.parser ? " WITH PARSER " + id(c.parser) : "") +
            (c.invisible ? " INVISIBLE" : "")
          );
        case "Comment":
          return "COMMENT " + c.text;
        case "OnUpdate":
          return "ON UPDATE " + expr(c.tree);
        case "PrimaryKey":
        case "Unique":
          return (
            (c.kind === "Unique" ? "UNIQUE" : "PRIMARY KEY") +
            (c.usingIndex
              ? " USING INDEX " + id(c.usingIndex)
              : inline
                ? ""
                : c.parts
                  ? " (" + indexParts(c.parts) + ")"
                  : " " + keys(c.columns)) +
            timing(c)
          );
        case "ForeignKey":
          return (
            (inline ? "" : "FOREIGN KEY " + keys(c.columns) + " ") +
            "REFERENCES " +
            path(c.table) +
            (c.references.length ? keys(c.references) : "") +
            opt(c.actions) +
            timing(c)
          );
        case "Default":
          return "DEFAULT " + expr(c.tree);
        case "Check":
          return (
            "CHECK (" +
            expr(c.tree) +
            ")" +
            (c.noInherit ? " NO INHERIT" : "") +
            (c.enforced === undefined
              ? ""
              : c.enforced
                ? " ENFORCED"
                : " NOT ENFORCED")
          );
        case "Generated":
          return "GENERATED ALWAYS AS (" + expr(c.tree) + ")" + opt(c.storage);
        case "Identity":
          return (
            "GENERATED " +
            c.generation.toUpperCase() +
            " AS IDENTITY" +
            (c.options ? " (" + c.options + ")" : "")
          );
        case "AutoIncrement":
          return "AUTO_INCREMENT";
        case "Null":
          return "NULL";
        case "NotNull":
          return "NOT NULL";
      }
    }
    return prefix + body(c) + (c.notValid ? " NOT VALID" : "");
  }
  const column = (c: Column) =>
    [
      id(c.name),
      type(c.dataType),
      ...c.constraints.map((k) => constraint(k, true)),
      ...(c.visibility ? [c.visibility.toUpperCase()] : []),
    ].join(" ");
  function action(a: AlterAction): string {
    function definition(
      action: Extract<
        AlterAction,
        { kind: "ChangeColumn" | "AddColumn" | "ModifyColumn" }
      >,
    ) {
      const p = action.position;
      return (
        column(action.column) +
        (!p ? "" : "first" in p ? " FIRST" : " AFTER " + id(p.after))
      );
    }
    switch (a.kind) {
      case "ChangeColumn":
        return "CHANGE COLUMN " + id(a.name) + " " + definition(a);
      case "AlterIndexVisibility":
        return (
          "ALTER INDEX " +
          id(a.name) +
          (a.invisible ? " INVISIBLE" : " VISIBLE")
        );
      case "RenameIndex":
      case "RenameConstraint":
        return (
          "RENAME " +
          (a.kind === "RenameIndex" ? "INDEX " : "CONSTRAINT ") +
          id(a.name) +
          " TO " +
          id(a.to)
        );
      case "ValidateConstraint":
        return "VALIDATE CONSTRAINT " + id(a.name);
      case "SetSchema":
        return "SET SCHEMA " + id(a.schema);
      case "DropKey":
        return (
          "DROP " + a.key + (a.key === "PRIMARY KEY" ? "" : " " + id(a.name))
        );
      case "AddIdentity":
        return "ALTER COLUMN " + id(a.name) + " ADD " + constraint(a.identity);
      case "SetIdentity":
        return (
          "ALTER COLUMN " +
          id(a.name) +
          (a.generation ? " SET GENERATED " + a.generation.toUpperCase() : "") +
          Object.values(a.options)
            .map((o) => " SET " + o)
            .join("")
        );
      case "DropExpression":
      case "DropIdentity":
        return (
          "ALTER COLUMN " +
          id(a.name) +
          " DROP " +
          (a.kind === "DropExpression" ? "EXPRESSION" : "IDENTITY") +
          exists(a.ifExists)
        );
      case "AddColumn":
        return "ADD COLUMN" + absent(a.ifNotExists) + " " + definition(a);
      case "ModifyColumn":
        return "MODIFY COLUMN " + definition(a);
      case "AddConstraint":
        return "ADD " + constraint(a.constraint);
      case "DropColumn":
      case "DropConstraint":
        return (
          (a.kind === "DropColumn" ? "DROP COLUMN" : "DROP CONSTRAINT") +
          exists(a.ifExists) +
          " " +
          id(a.name) +
          opt(a.behavior)
        );
      case "RenameColumn":
        return "RENAME COLUMN " + id(a.name) + " TO " + id(a.to);
      case "RenameTable":
        return "RENAME TO " + path(a.to);
      case "AlterType":
        return (
          "ALTER COLUMN " +
          id(a.name) +
          " TYPE " +
          type(a.dataType) +
          (a.using ? " USING " + expr(a.using) : "")
        );
      case "SetExpression":
        return (
          "ALTER COLUMN " +
          id(a.name) +
          " SET EXPRESSION AS (" +
          expr(a.tree) +
          ")"
        );
      case "SetDefault":
        return "ALTER COLUMN " + id(a.name) + " SET DEFAULT " + expr(a.tree);
      case "SetNotNull":
      case "DropNotNull":
      case "DropDefault":
        return (
          "ALTER COLUMN " +
          id(a.name) +
          " " +
          {
            SetNotNull: "SET NOT NULL",
            DropNotNull: "DROP NOT NULL",
            DropDefault: "DROP DEFAULT",
          }[a.kind]
        );
    }
  }
  const partitions = partitionSQL(id, expr);
  function statement(s: Statement): string {
    switch (s.kind) {
      case "SetSession":
        return s.sql;
      case "CreateTable":
        if (s.mysqlLike)
          return (
            "CREATE " +
            (s.temporary ? "TEMPORARY " : "") +
            "TABLE" +
            absent(s.ifNotExists) +
            " " +
            path(s.name) +
            " LIKE " +
            path(s.mysqlLike)
          );
        return (
          "CREATE " +
          (s.temporary ? "TEMPORARY " : "") +
          "TABLE" +
          absent(s.ifNotExists) +
          " " +
          path(s.name) +
          (s.partitionOf
            ? " PARTITION OF " +
              path(s.partitionOf.parent) +
              (s.partitionOverrides
                ? " (" +
                  s.partitionOverrides
                    .map((local, i, list) => {
                      // PostgreSQL allows one override clause per inherited column.
                      if (
                        local.column !== undefined &&
                        list[i - 1]?.column === local.column
                      )
                        return " " + constraint(local.constraint, true);
                      const clause =
                        local.column === undefined
                          ? constraint(local.constraint)
                          : id(local.column) +
                            " " +
                            constraint(local.constraint, true);
                      return (i ? ", " : "") + clause;
                    })
                    .join("") +
                  ")"
                : "") +
              " " +
              partitions.child(s.partitionOf.bound)
            : " (" +
              [
                ...(s.likeWithDefaultsAndConstraints
                  ? [
                      "LIKE " +
                        path(s.likeWithDefaultsAndConstraints) +
                        " INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING GENERATED",
                    ]
                  : []),
                ...s.columns.map(column),
                ...s.constraints.map((c) => constraint(c)),
              ].join(", ") +
              ")") +
          Object.entries(s.options)
            .map(([k, v]) => " " + k + "=" + v)
            .join("") +
          (s.partitionBy ? partitions.by(s.partitionBy) : "")
        );
      case "DropTable":
        return (
          "DROP " +
          (s.temporary ? "TEMPORARY " : "") +
          "TABLE" +
          exists(s.ifExists) +
          " " +
          s.names.map(path).join(", ") +
          opt(s.behavior)
        );
      case "AlterTable":
        return (
          "ALTER TABLE" +
          exists(s.ifExists) +
          (s.only ? " ONLY" : "") +
          " " +
          path(s.name) +
          " " +
          (s.addPartitions
            ? "ADD PARTITION" + partitions.definitions(s.addPartitions)
            : s.partitionLink
              ? s.partitionLink.bound
                ? "ATTACH PARTITION " +
                  path(s.partitionLink.child) +
                  " " +
                  partitions.child(s.partitionLink.bound)
                : "DETACH PARTITION " + path(s.partitionLink.child)
              : s.partitionBy
                ? partitions.by(s.partitionBy).trimStart()
                : [
                    ...Object.entries(s.options ?? {}).map(
                      ([name, value]) => name + "=" + value,
                    ),
                    ...s.actions.map(action),
                    ...ddlOptions(s),
                  ].join(", ") +
                  (s.partitionBy === null ? " REMOVE PARTITIONING" : "")
          ).trimStart()
        );
      case "CreateExtension":
        return (
          "CREATE EXTENSION" +
          absent(s.ifNotExists) +
          " " +
          id(s.name) +
          (s.schema ? " SCHEMA " + id(s.schema) : "") +
          (s.version ? " VERSION " + s.version : "") +
          (s.cascade ? " CASCADE" : "")
        );
      case "AlterExtension":
        return (
          "ALTER EXTENSION " +
          id(s.name) +
          " UPDATE" +
          (s.version ? " TO " + s.version : "")
        );
      case "DropExtension":
        return (
          "DROP EXTENSION" +
          exists(s.ifExists) +
          " " +
          id(s.name) +
          opt(s.behavior)
        );
      case "AttachIndexPartition":
        return (
          "ALTER INDEX " + path(s.name) + " ATTACH PARTITION " + path(s.child)
        );
      case "CreateIndex":
        return (
          "CREATE " +
          (s.unique
            ? "UNIQUE "
            : s.fulltext
              ? "FULLTEXT "
              : s.spatial
                ? "SPATIAL "
                : "") +
          "INDEX" +
          (s.concurrently ? " CONCURRENTLY" : "") +
          absent(s.ifNotExists) +
          (s.name.length ? " " + path(s.name) : "") +
          (s.only ? " ON ONLY " : " ON ") +
          path(s.table) +
          (s.method ? " USING " + id(s.method) : "") +
          " (" +
          indexParts(s.columns) +
          ")" +
          (s.include ? " INCLUDE " + keys(s.include) : "") +
          (s.mysqlBtree ? " USING BTREE" : "") +
          (s.indexComment ? " COMMENT " + s.indexComment : "") +
          (s.parser ? " WITH PARSER " + id(s.parser) : "") +
          (s.invisible ? " INVISIBLE" : "") +
          (s.options
            ? " WITH (" +
              s.options.map((o) => id(o.name) + " = " + o.value).join(", ") +
              ")"
            : "") +
          (s.where ? " WHERE " + expr(s.where) : "") +
          opt(ddlOptions(s).join(" "))
        );
      case "DropIndex":
        return (
          "DROP INDEX" +
          (s.concurrently ? " CONCURRENTLY" : "") +
          exists(s.ifExists) +
          " " +
          path(s.name) +
          (s.table ? " ON " + path(s.table) : "") +
          opt(ddlOptions(s).join(" "))
        );
      case "CreateDomain":
        return [
          "CREATE DOMAIN",
          path(s.name),
          "AS",
          type(s.dataType),
          ...s.constraints.map((c) => constraint(c, true)),
        ].join(" ");
      case "AlterSequence":
        return ["ALTER SEQUENCE", path(s.name), ...s.options].join(" ");
      case "CreateSequence":
        return [
          "CREATE SEQUENCE" + absent(s.ifNotExists),
          path(s.name),
          ...s.options,
        ].join(" ");
      case "CreateView":
        return (
          "CREATE " +
          (s.replace ? "OR REPLACE " : "") +
          "VIEW " +
          path(s.name) +
          " AS SELECT " +
          (s.columns.length ? s.columns.map(path).join(", ") : "*") +
          " FROM " +
          path(s.from) +
          (s.where ? " WHERE " + expr(s.where) : "")
        );
      case "DropView":
      case "DropSequence":
      case "DropDomain":
        return (
          "DROP " +
          s.kind.slice(4).toUpperCase() +
          exists(s.ifExists) +
          " " +
          path(s.name) +
          opt(s.behavior ?? null)
        );
      case "AddEnumValue":
        return (
          "ALTER TYPE " +
          path(s.name) +
          " ADD VALUE " +
          s.value +
          (s.before ? " BEFORE " + s.before : "")
        );
      case "CreateEnum":
        return (
          "CREATE TYPE " +
          path(s.name) +
          " AS ENUM (" +
          s.values.join(", ") +
          ")"
        );
      case "DropType":
        return "DROP TYPE" + exists(s.ifExists) + " " + path(s.name);
      case "Truncate":
        return (
          "TRUNCATE TABLE " +
          s.names.map(path).join(", ") +
          (s.identity ? " " + s.identity + " IDENTITY" : "") +
          opt(s.behavior)
        );
      case "RenameTable":
        return "RENAME TABLE " + path(s.name) + " TO " + path(s.to);
      case "CreateSchema":
      case "CreateDatabase":
      case "DropSchema":
      case "DropDatabase":
        return (
          s.kind.replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase() +
          (s.kind.startsWith("Drop")
            ? exists(s.conditional)
            : absent(s.conditional)) +
          " " +
          id(s.name) +
          opt(s.behavior ?? null)
        );
    }
  }
  return statements.map((s) => statement(s) + ";").join("\n");
}

function timing(c: { deferrable?: boolean; initiallyDeferred?: boolean }) {
  return (
    (c.deferrable === undefined
      ? ""
      : c.deferrable
        ? " DEFERRABLE"
        : " NOT DEFERRABLE") +
    (c.initiallyDeferred === undefined
      ? ""
      : c.initiallyDeferred
        ? " INITIALLY DEFERRED"
        : " INITIALLY IMMEDIATE")
  );
}
