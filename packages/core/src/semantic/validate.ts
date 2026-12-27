import { queryScopes } from "./query.js";
import { namedWindowIssue } from "../parser/subquery.js";
import { windowIssue } from "../parser/window.js";
import type { Context, Diagnostic } from "sql-ddl-kit-types";
export type { Context, Diagnostic } from "sql-ddl-kit-types";
import { constraintDiagnostics } from "./constraints.js";
import { validatePartition } from "./partitions.js";
import { declaredDomains, checkDomainValue, constant } from "./domains.js";
import { withSetting } from "../dialects/session.js";
import { attributes, type Attributes, type ColumnInfo } from "./attributes.js";
import {
  type Size,
  expressionSize,
  declaredSize,
  modifiers,
  assignmentRisks,
} from "./size.js";
import { buildSchema } from "../schema.js";
import { children } from "../dependencies.js";
import { parseExpression, type Expression } from "../parser/expression.js";
import type { Target } from "../dialects/index.js";
import type { CreateTable, Column, DataType } from "../ast.js";
import type { Span } from "../lexer.js";
import {
  inOtherVersion,
  registry,
  acceptsArity,
  type FunctionSignature,
} from "./registry.js";

import { rules, literalType, mysqlCall, type Conversion } from "./types.js";

export interface InferenceOptions {
  columns?: Record<string, string>;
  tables?: Record<string, Record<string, string>>;
  parameters?: string[];
  destination?: string;
}
export interface TypedExpression extends Span, Size, Attributes {
  kind: Expression["kind"];
  name?: string;
  operator?: string;
  text?: string;
  type: string | undefined;
  children: TypedExpression[];
  convertedTo?: string;
}
export interface Inference {
  context: Context;
  table?: string;
  column?: string;
  type?: string;
  destination?: string;
  conversion?: Conversion;
  risks: string[];
  destinationSize?: Size;
  destinationAttributes?: Attributes;
  tree: TypedExpression;
}
export interface ValidationResult {
  dialect: Target["dialect"];
  version: string;
  /** False on errors, null on warnings alone, true otherwise. */
  valid: boolean | null;
  /** Additional definition kinds preserved by a plugin but not semantically checked. */
  unvalidatedObjects?: string[];
  /** True when no warnings or unchecked plugin definitions remain. */
  complete: boolean;
  columns: ColumnInfo[];
  expressions: Inference[];
  domainExpressions?: Inference[];
  diagnostics: Diagnostic[];
}

export type InferenceResult = Omit<ValidationResult, "expressions"> & Inference;

export function inferExpression(
  input: string | Expression,
  target: Target,
  options: InferenceOptions = {},
): InferenceResult {
  const root =
    typeof input === "string" ? parseExpression(input, target) : input;
  const { expressions, ...result } = validateModel(
    buildSchema("", target),
    target,
    root,
    options,
  );
  return { ...result, ...expressions[0] };
}
export function validateSchema(sql: string, target: Target): ValidationResult {
  return validateModel(buildSchema(sql, target), target);
}
export function validateModel(
  db: import("../schema.js").Schema,
  target: Target,
  standalone?: Expression,
  options: InferenceOptions = {},
) {
  const pg = target.dialect === "postgresql";
  const { version, byName } = registry(target);
  if (target.dialect === "postgresql" && db.domains.length)
    target = {
      ...target,
      catalogTypes: [
        ...(target.catalogTypes ?? []),
        ...declaredDomains(db.domains, attributes(target, version).normal),
      ],
    };
  const initial = attributes(target, version);
  const enumLabels = new Map<string, readonly string[]>();
  if (initial.types)
    for (const [key, spec] of initial.types)
      if (spec.labels) enumLabels.set(key, spec.labels);
  for (const e of db.types) {
    const labels = e.values.map((label) =>
      label.slice(1, -1).replaceAll("''", "'"),
    );
    enumLabels.set(e.name.join("."), labels);
    if (e.name[0] === "public") enumLabels.set(e.name[1], labels);
  }
  function validateType(
    dt: DataType,
    issue: (code: string, message: string) => void,
  ) {
    if (!pg || dt.builtIn || dt.extension) return;
    const key = initial.typeName(dt);
    if (enumLabels.has(key) || db.tables.some((t) => t.name.join(".") === key))
      return;
    const entry = initial.types?.get(key);
    if (!entry || (entry.extension && !db.extensions.includes(entry.extension)))
      issue(
        "UNKNOWN_TYPE",
        "Type " +
          dt.name +
          " is not declared in this schema or the target catalog",
      );
  }
  function badLiteral(text: string, to: string) {
    const labels = enumLabels.get(to);
    return labels && text.startsWith("'")
      ? !labels.includes(text.slice(1, -1).replaceAll("''", "'"))
      : invalidLiteral(text, to);
  }
  let current = target;
  const sessions = db.sessionChanges.map((change) => {
    current = withSetting(current, change);
    return {
      offset: change.end.offset,
      settings: attributes(current, version),
    };
  });
  function at(node: Span) {
    for (let i = sessions.length - 1; i >= 0; i--)
      if (sessions[i].offset <= node.start.offset) return sessions[i].settings;
    return initial;
  }
  const model = rules(
    pg,
    version,
    db.extensions,
    enumLabels,
    target.dialect === "postgresql" ? target.plugins : undefined,
    target.dialect === "postgresql" && !!target.catalogCollations,
    initial.types,
  );

  const columns: ColumnInfo[] = [];
  const info = new Map<Column, Attributes & { type: string }>();
  const diagnostics: Diagnostic[] = [],
    expressions: Inference[] = [];
  let parameter = 0;
  function score(fn: FunctionSignature, args: (string | undefined)[]) {
    if (!fn.parameters) return 0;
    let result = 0;
    for (const [i, arg] of args.entries()) {
      const p =
        fn.variadic && i >= fn.parameters.length - 1
          ? fn.variadic
          : fn.parameters[i];
      if (!arg || !p || arg === "parameter") continue;
      const n = model.rank(arg, p);
      if (n < 0) return -1;
      result += n;
    }
    return result;
  }
  function inspect(
    table: Pick<CreateTable, "name" | "columns">,
    root: Expression,
    context: Context,
    column?: Column,
    virtual = false,
  ) {
    const settings = at(root),
      normalize = settings.normal;
    function report(
      e: Span,
      code: string,
      message: string,
      name?: string,
      warning = false,
    ) {
      diagnostics.push({
        severity: warning ? "warning" : "error",
        code,
        message,
        context,
        table: table.name.join("."),
        column: column?.name,
        function: name,
        start: e.start,
        end: e.end,
      });
    }
    const start = diagnostics.length;
    const restricted = context === "generated" || context === "index";
    // A PostgreSQL ARRAY constructor is typed from a direct cast, never
    // implicitly from the column receiving its result.
    const arrayCasts = new WeakMap<Expression, string>();
    const shapes = new WeakMap<Expression, { size: string; fixed: boolean }>();
    let queryDepth = 0;
    const scopes = queryScopes(
      pg,
      options.tables,
      settings.typeName,
      model.common,
      visit,
    );
    function visit(e: Expression): TypedExpression {
      const issue = (code: string, message: string, warning = false) =>
        report(e, code, message, undefined, warning);
      if (e.kind === "Reference" && queryDepth) {
        const f = scopes.lookup(e.name, issue);
        if (f)
          return {
            kind: e.kind,
            name: e.name.join("."),
            type: f.type,
            start: e.start,
            end: e.end,
            children: [],
          };
      }
      if (e.kind === "Reference" && standalone && options.columns) {
        const ref = e.name.at(-1)!;
        const key = Object.keys(options.columns).find((k) =>
          pg ? k === ref : k.toLowerCase() === ref.toLowerCase(),
        );
        if (key !== undefined) {
          const declared = options.columns[key];
          const attributes = settings.column(declared, settings.db, issue);
          return {
            kind: e.kind,
            name: e.name.join("."),
            start: e.start,
            end: e.end,
            children: [],
            ...attributes,
            ...declaredSize(attributes.type, modifiers(declared), pg),
          };
        }
      }
      let attrs: Attributes | undefined;
      if (pg && e.kind === "Cast" && e.dataType.dimensions.length)
        arrayCasts.set(e.operand, settings.typeName(e.dataType));
      const hint = arrayCasts.get(e);
      if (hint && (e.kind === "Group" || e.kind === "Array"))
        for (const item of e.items) arrayCasts.set(item, hint);
      const inputs = e.kind === "Subquery" ? [] : children(e).map(visit);
      let type = infer(e, inputs);
      // Parentheses and array casts preserve the constructor dimensions.
      if (
        e.kind === "Group" ||
        (e.kind === "Cast" && e.dataType.dimensions.length)
      ) {
        const shape = shapes.get(e.kind === "Group" ? e.items[0] : e.operand);
        if (shape) shapes.set(e, shape);
      }
      let size = expressionSize(e, type, inputs, pg, settings.increment);
      if (e.kind === "Reference") {
        const ref = e.name.at(-1)!;
        const same = (k: string) =>
          pg ? k === ref : k.toLowerCase() === ref.toLowerCase();
        const col = table.columns.find((c) => same(c.name));
        if (col) attrs = info.get(col);
        size = declaredSize(type, col?.dataType.arguments ?? [], pg);
      }
      if (
        !pg &&
        type === "decimal" &&
        e.kind === "Call" &&
        ["ceil", "ceiling", "floor"].includes(e.name.at(-1)!.toLowerCase()) &&
        size.precision !== undefined &&
        size.precision <= 18
      )
        type = "bigint";
      if (
        !pg &&
        e.kind === "Binary" &&
        e.operator === "DIV" &&
        inputs[0].precision !== undefined &&
        inputs[0].precision <= 9
      )
        type = "int";
      const detail =
        "name" in e
          ? { name: e.name.join(".") }
          : "operator" in e
            ? { operator: e.operator }
            : "text" in e
              ? { text: e.text }
              : {};
      return {
        kind: e.kind,
        ...detail,
        ...(attrs ?? settings.expression(e, type, inputs, issue)),
        start: e.start,
        end: e.end,
        type,
        children: inputs,
        ...size,
      };
    }
    function infer(
      e: Expression,
      inputs: TypedExpression[],
    ): string | undefined {
      const aggregate = e.kind === "Call" ? e.aggregate : undefined;
      const arity = e.kind === "Call" ? e.args.length : inputs.length;
      const args = (
        aggregate
          ? inputs.slice(0, arity + (aggregate.withinGroup?.length ?? 0))
          : inputs
      ).map((n) => n.type);
      function issue(code: string, message: string, warning = false) {
        report(e, code, message, undefined, warning);
      }
      function convert(i: number, to?: string, input = inputs[i]) {
        if (!to || !input?.type || input.type === to) return;
        input.convertedTo = to;
        if (
          pg &&
          input.type === "unknown" &&
          input.text &&
          badLiteral(input.text, to)
        )
          report(input, "INVALID_LITERAL", "Invalid literal for " + to);
      }
      function common(indexes: number[]) {
        const type = model.common(
          indexes.map((i) => args[i]),
          issue,
        );
        indexes.forEach((i) => convert(i, type));
        return type;
      }
      if (e.kind === "Subquery") {
        if (context !== "expression")
          issue(
            "DISALLOWED_SUBQUERY",
            "Subqueries are not allowed in " + context + " expressions",
          );
        const problem = namedWindowIssue(e, pg, children);
        if (problem) issue("INVALID_WINDOW", problem);
        queryDepth++;
        const fields = scopes.query(e, issue, inputs);
        queryDepth--;
        if (e.mode === "exists") return pg ? "boolean" : "int";
        if (fields.length > 1) {
          if (e === root || e.mode === "array")
            issue(
              "SUBQUERY_ARITY",
              "A scalar or array subquery must select one column",
            );
          return "record";
        }
        const value = fields[0]?.type;
        // MySQL exposes full-width INT fields through a scalar subquery as
        // BIGINT. Small literal expressions retain their narrower metadata.
        if (!pg && value) {
          if (["tinyint", "smallint", "mediumint"].includes(value))
            return "int";
          const projected = e.select.items[0].expression;
          const wide = (x: Expression): boolean =>
            x.kind === "Reference" ||
            (x.kind === "Literal" && x.text === "*") ||
            (x.kind === "Call" && x.args.some(wide));
          if (value === "int" && (e.setOperations.length || wide(projected)))
            return "bigint";
        }
        return e.mode === "array" && value ? value + "[]" : value;
      }
      if (e.kind === "Call" && e.sqlJson) {
        const j = e.sqlJson,
          fn = e.name[0].toLowerCase();
        const columnOrQuery = (x: Expression): boolean =>
          x.kind === "Reference" ||
          x.kind === "Subquery" ||
          children(x).some(columnOrQuery);
        for (const mode of [j.onEmpty, j.onError]) {
          if (typeof mode === "object") {
            const arg = mode.defaultArgument;
            if (columnOrQuery(e.args[arg]))
              issue(
                "INVALID_JSON_DEFAULT",
                "SQL/JSON defaults cannot contain column references or queries",
              );
            if (pg && j.returning) convert(arg, settings.typeName(j.returning));
          }
        }
        if (!j.returning) {
          if (j.construction)
            return j.construction === "serialize" ? "text" : "json";
          return !pg
            ? "varchar"
            : fn === "json_exists"
              ? "boolean"
              : fn === "json_query"
                ? "jsonb"
                : "text";
        }
        const dt = j.returning;
        validateType(dt, issue);
        if (!pg && /^(un)?signed/i.test(dt.name)) return "bigint";
        if (!pg && /^char$/i.test(dt.name)) return "varchar";
        return settings.typeName(dt) + (dt.dimensions.length ? "[]" : "");
      }
      if (e.kind === "Collate") return args[0];
      if (e.kind === "Parameter") {
        const i = e.text === "?" ? parameter++ : Number(e.text.slice(1)) - 1;
        const t = options.parameters?.[i];
        if (!t)
          issue(
            "UNBOUND_PARAMETER",
            "Supply a type for parameter " + (i + 1),
            true,
          );
        return t ? normalize(t) : "parameter";
      }
      if (e.kind === "Case") {
        const first = e.subject ? 1 : 0,
          values: number[] = [];
        for (let i = 0; i < e.branches.length; i++) {
          const j = first + 2 * i;
          if (
            pg &&
            !first &&
            args[j] &&
            !["boolean", "unknown", "null", "parameter"].includes(args[j]!)
          )
            issue("INVALID_CONDITION", "CASE WHEN requires a boolean");
          if (pg && first)
            model.operator("=", args[0], args[j], issue, restricted, (i, to) =>
              convert(i === 0 ? 0 : j, to),
            );
          values.push(j + 1);
        }
        if (e.otherwise) values.unshift(args.length - 1);
        return common(values);
      }
      if (e.kind === "Array") {
        const hint = arrayCasts.get(e);
        if (!e.items.length && !hint) {
          issue(
            "UNTYPED_EMPTY_ARRAY",
            "Cast the empty array to an explicit array type",
          );
          return;
        }
        // PostgreSQL defers shape checks to execution unless constant folding
        // evaluates the constructor while creating a generated column.
        const rows = e.items.map((entry) => shapes.get(entry));
        const known = rows.filter((row) => row !== undefined);
        const fixed = e.items.every(
          (entry, i) => entry.kind === "Literal" || rows[i]?.fixed,
        );
        if (new Set(known.map((row) => row.size)).size > 1) {
          issue(
            "ARRAY_DIMENSION_MISMATCH",
            "Array elements must have matching dimensions",
            !fixed || context === "default" || context === "check",
          );
        } else if (
          known.length < rows.length &&
          args.some((t) => t?.endsWith("[]"))
        ) {
          // The type OID alone tells us neither the rank nor the lower bounds.
          issue(
            "UNRESOLVED_ARRAY_DIMENSIONS",
            "Actual subarray dimensions and lower bounds are required",
            true,
          );
        } else {
          // ExecEvalArrayExpr collapses all-empty subarrays to a single empty array.
          const size =
            !rows.length || known[0]?.size === ""
              ? ""
              : rows.length + "/" + (known[0]?.size ?? "");
          if (size.split("/").length > 7)
            issue(
              "ARRAY_RANK_LIMIT",
              "PostgreSQL supports at most six array dimensions",
              !fixed || context === "default" || context === "check",
            );
          shapes.set(e, { size, fixed });
        }
        if (hint) {
          const target = args.some((t) => t?.endsWith("[]"))
            ? hint + "[]"
            : hint;
          args.forEach((from, i) => {
            if (model.conversion(from, target) === "incompatible")
              issue("INVALID_CAST", "Cannot cast array element to " + target);
            convert(i, target);
          });
          return hint + "[]";
        }
        const item = common(args.map((_, i) => i));
        // Arrays of every rank have the same PostgreSQL array type OID.
        if (item?.endsWith("[]")) return item;
        return item ? item + "[]" : undefined;
      }
      if (e.kind === "Subscript") {
        // PostgreSQL interprets consecutive dimensions as one access.
        // A colon in any dimension makes the entire result an array.
        let source = inputs[0],
          operand = e.operand;
        let sliced = !!e.slice;
        while (operand.kind === "Subscript") {
          sliced ||= !!operand.slice;
          operand = operand.operand;
          source = source.children[0];
        }
        const t = source.type;
        if (t?.endsWith("[]")) {
          for (const bound of e.slice ? inputs[1].children : [inputs[1]]) {
            if (
              bound.type &&
              ["incompatible", "explicit"].includes(
                model.conversion(bound.type, "integer"),
              )
            )
              issue("INVALID_SUBSCRIPT", "Array subscript requires an integer");
            convert(1, "integer", bound);
          }
          return sliced ? t : t.slice(0, -2);
        }
        if (t === "jsonb" && !sliced) return t;
        if (t && t !== "parameter")
          issue("INVALID_SUBSCRIPT", "Cannot subscript " + t);
        return;
      }
      if (e.kind === "Group") return args[0];
      if (e.kind === "List") return "record";
      if (e.kind === "Literal") {
        if (
          !pg &&
          /^\d+$/.test(e.text) &&
          BigInt(e.text) > 9223372036854775807n &&
          BigInt(e.text) <= 18446744073709551615n
        )
          return "bigint";
        return literalType(e.text, pg);
      }
      if (e.kind === "Unary") {
        if (e.operator === "AT LOCAL")
          return infer(
            {
              kind: "Call",
              name: ["pg_catalog", "timezone"],
              args: [e.operand],
              start: e.start,
              end: e.end,
            },
            inputs,
          );
        if (e.operator === "ISNULL" || e.operator === "NOTNULL")
          return "boolean";
        if (e.operator.startsWith("IS ")) {
          if (
            args[0] &&
            !["json", "jsonb", "bytea", "parameter"].includes(args[0]) &&
            model.rank(args[0], "text") < 0
          )
            issue(
              "OPERATOR_TYPE_MISMATCH",
              "IS JSON requires JSON, text or bytea",
            );
          return "boolean";
        }
        if (e.operator.startsWith("INTERVAL ")) return "interval";
        if (e.operator === "NOT" || e.operator === "!") {
          if (
            pg &&
            args[0] &&
            !["boolean", "unknown", "null", "parameter"].includes(args[0])
          )
            issue("INVALID_CONDITION", "NOT requires a boolean");
          return pg ? "boolean" : "int";
        }
        return model.operator(
          e.operator,
          "-",
          args[0],
          issue,
          restricted,
          convert,
        );
      }
      if (e.kind === "Binary") {
        const op = e.operator.replace(/^NOT /, "").replace(/ SYMMETRIC$/, "");
        if (op === "OVERLAPS") {
          if (
            e.left.kind !== "List" ||
            e.left.items.length !== 2 ||
            e.right.kind !== "List" ||
            e.right.items.length !== 2
          ) {
            issue("INVALID_CONDITION", "OVERLAPS requires two pairs");
            return;
          }
          return infer(
            {
              kind: "Call",
              name: ["pg_catalog", "overlaps"],
              args: [...e.left.items, ...e.right.items],
              start: e.start,
              end: e.end,
            },
            [...inputs[0].children, ...inputs[1].children],
          );
        }
        if (
          e.quantifier &&
          e.right.kind === "Subquery" &&
          e.right.mode === "scalar"
        ) {
          if (pg) model.operator(op, args[0], args[1], issue, restricted);
          return pg ? "boolean" : "int";
        }
        if (e.quantifier) {
          const array = args[1];
          if (!array?.endsWith("[]"))
            issue("INVALID_CONDITION", "Expected array after " + e.quantifier);
          else {
            const result = model.operator(
              op,
              args[0],
              array.slice(0, -2),
              issue,
              restricted,
            );
            if (result && result !== "boolean")
              issue(
                "INVALID_CONDITION",
                "Quantified comparison must return boolean",
              );
          }
          return "boolean";
        }
        if (op === "||" && settings.modes.has("PIPES_AS_CONCAT"))
          return mysqlCall("concat", args, undefined, model.common, issue);
        if (
          !pg &&
          ["/", "DIV", "MOD", "%"].includes(op) &&
          inputs[1].text === "0" &&
          settings.modes.has("ERROR_FOR_DIVISION_BY_ZERO")
        )
          issue("DIVISION_BY_ZERO", "Division by zero can fail on write", true);
        if (
          [
            "IN",
            "BETWEEN",
            "IS",
            "IS NOT",
            "IS DISTINCT FROM",
            "IS NOT DISTINCT FROM",
            "LIKE",
            "REGEXP",
            "RLIKE",
            "SOUNDS LIKE",
            "ILIKE",
            "SIMILAR TO",
            "MEMBER OF",
          ].includes(op)
        ) {
          if (pg && ["LIKE", "ILIKE", "SIMILAR TO"].includes(op)) {
            for (const [i, arg] of args.entries()) {
              if (arg && arg !== "bytea" && model.rank(arg, "text") < 0)
                issue("OPERATOR_TYPE_MISMATCH", "LIKE requires text or bytea");
              else if (arg !== "bytea") convert(i, "text");
            }
          }
          if (pg && op.includes("DISTINCT FROM"))
            model.operator("=", args[0], args[1], issue, restricted, convert);
          if (
            pg &&
            (op === "IS" || op === "IS NOT") &&
            args[1] === "boolean" &&
            args[0] &&
            model.rank(args[0], "boolean") < 0
          )
            issue(
              "INVALID_CONDITION",
              "IS TRUE and IS FALSE require boolean input",
            );
          if (pg && (op === "IN" || op === "BETWEEN"))
            for (const item of inputs[1].kind === "List"
              ? inputs[1].children
              : [inputs[1]])
              model.operator(
                op === "BETWEEN"
                  ? item === inputs[1].children[0]
                    ? ">="
                    : "<="
                  : "=",
                args[0],
                item.type,
                issue,
                restricted,
                (i, to) =>
                  convert(
                    i,
                    to,
                    i === 0
                      ? inputs[0]
                      : item.kind === "Group"
                        ? item.children[0]
                        : item,
                  ),
              );
          return pg ? "boolean" : "int";
        }
        if (
          !pg &&
          ["+", "-"].includes(op) &&
          e.right.kind === "Unary" &&
          e.right.operator.startsWith("INTERVAL ")
        )
          return temporalResult(args[0], e.right.operator);
        // PostgreSQL resolves AT TIME ZONE as timezone(zone, value).
        if (op === "AT TIME ZONE") {
          return infer(
            {
              kind: "Call",
              name: ["pg_catalog", "timezone"],
              args: [e.right, e.left],
              start: e.start,
              end: e.end,
            },
            [inputs[1], inputs[0]],
          );
        }
        return model.operator(op, args[0], args[1], issue, restricted, convert);
      }
      if (e.kind === "Cast") {
        validateType(e.dataType, issue);
        let dest =
          settings.typeName(e.dataType) +
          (e.dataType.dimensions.length ? "[]" : "");
        if (!pg && dest === "char") dest = "varchar";
        const from = args[0];
        if (pg && from && from !== "parameter") {
          if (model.conversion(from, dest) === "incompatible")
            issue("INVALID_CAST", "Cannot cast " + from + " to " + dest);
          else if (
            restricted &&
            !model.castImmutable(from, dest, enumLabels.has(from))
          )
            issue(
              "NON_IMMUTABLE_CAST",
              "Cast from " + from + " to " + dest + " is not immutable",
            );
        }
        convert(0, dest);
        return dest;
      }

      let name: string, qualifier: string | undefined;
      if (e.kind === "Reference") {
        const ref = e.name.at(-1)!;
        const col = table.columns.find((c) =>
          pg ? c.name === ref : c.name.toLowerCase() === ref.toLowerCase(),
        );
        if (col) {
          const qualifier = e.name.at(-2);
          if (qualifier && qualifier !== table.name.at(-1))
            report(e, "UNKNOWN_TABLE", "Unknown table qualifier " + qualifier);
          if (
            context === "default" &&
            (pg ||
              col === column ||
              col.constraints.some(
                (c) =>
                  c.kind === "AutoIncrement" ||
                  ((c.kind === "Generated" ||
                    (c.kind === "Default" && c.tree.kind !== "Literal")) &&
                    table.columns.indexOf(col) >
                      table.columns.indexOf(column!)),
              ))
          )
            report(
              e,
              "INVALID_DEFAULT_REFERENCE",
              "Invalid reference to " + ref + " in DEFAULT",
            );
          if (
            pg &&
            context === "index" &&
            col.constraints.some(
              (c) => c.kind === "Generated" && c.storage !== "stored",
            )
          )
            report(
              e,
              "VIRTUAL_COLUMN_INDEX",
              "Cannot index a PostgreSQL virtual column",
            );
          if (!pg && context === "check" && column && column !== col)
            report(
              e,
              "INVALID_CHECK_REFERENCE",
              "Column CHECK cannot reference " + ref,
            );
          if (context === "generated") {
            const generated = col.constraints.some(
              (c) => c.kind === "Generated",
            );
            if (!pg && col.dataType.name.toLowerCase() === "vector")
              report(
                e,
                "VECTOR_COLUMN_REFERENCE",
                "MySQL generated columns cannot reference VECTOR columns",
              );
            if (
              generated &&
              (pg ||
                table.columns.indexOf(col) >= table.columns.indexOf(column!))
            )
              report(
                e,
                "GENERATED_COLUMN_REFERENCE",
                "Invalid reference to generated column " + ref,
              );
            if (!pg && col.constraints.some((c) => c.kind === "AutoIncrement"))
              report(
                e,
                "AUTO_INCREMENT_REFERENCE",
                "Cannot derive a generated column from " + ref,
              );
          }
          return info.get(col)?.type;
        }
        if (
          e.quoted ||
          !/^(current_(date|time|timestamp|user)|localtime|localtimestamp|session_user|user)$/i.test(
            ref,
          )
        ) {
          report(e, "UNKNOWN_COLUMN", "Unknown column " + ref);
          return;
        }
        name = ref.toLowerCase();
      } else {
        if (pg && e.name.length === 1 && e.name[0] === "trim") {
          const side =
            e.trimDirection === "LEADING"
              ? "ltrim"
              : e.trimDirection === "TRAILING"
                ? "rtrim"
                : "btrim";
          return infer(
            {
              ...e,
              name: ["pg_catalog", side],
              args: e.args.slice().reverse(),
            },
            inputs.slice().reverse(),
          );
        }
        if (!pg && e.trimDirection)
          return mysqlCall("trim", args, undefined, model.common, issue);
        if (e.usingCharset)
          return e.usingCharset.toLowerCase() === "binary"
            ? "varbinary"
            : "varchar";
        name = pg ? e.name.at(-1)! : e.name.at(-1)!.toLowerCase();
        qualifier = e.name.at(-2);
        if (pg && e.extractField) args.unshift("text");
      }
      const fail = (code: string, reason: string, warning = false) =>
        report(e, code, name + " " + reason, name, warning);
      if (aggregate && context !== "expression") {
        fail(
          "DISALLOWED_" + context.toUpperCase() + "_FUNCTION",
          "cannot use aggregate or window clauses in this context",
        );
        return;
      }
      let candidates = byName.get(name) ?? [];
      if (qualifier === "pg_catalog" && pg)
        candidates = candidates.filter((f) => !f.extension);
      else if (qualifier)
        candidates = candidates.filter(
          (f) => f.extension && (!f.schema || f.schema === qualifier),
        );
      else if (pg) candidates = candidates.filter((f) => f.visible !== false);
      if (!candidates.length) {
        if (!qualifier && inOtherVersion(target, name)) {
          fail(
            "FUNCTION_UNAVAILABLE",
            "is not registered for " + target.dialect + " " + version,
          );
          return;
        }
        fail(
          "UNKNOWN_FUNCTION",
          "is outside the " + target.dialect + " " + version + " registry",
          (pg && qualifier !== "pg_catalog") || context === "default",
        );
        return;
      }
      const available = candidates.filter(
        (f) => !f.extension || db.extensions.includes(f.extension),
      );
      if (!available.length) {
        fail(
          "MISSING_EXTENSION",
          "requires " +
            [...new Set(candidates.map((f) => f.extension))].join(" or "),
        );
        return;
      }
      if (aggregate) {
        const c = aggregate;
        if (!queryDepth && (typeof c.over === "string" || c.over?.base))
          fail(
            "UNRESOLVED_WINDOW",
            "requires a surrounding WINDOW definition",
            true,
          );
        const invalid = windowIssue(c, pg, name, arity);
        if (invalid) fail("INVALID_WINDOW", invalid);
        if (
          !available.some(
            (f) => f.kind === "aggregate" || (c.over && f.kind === "window"),
          )
        )
          fail("INVALID_AGGREGATE", "does not support these clauses");
        if (
          c.over &&
          (c.quantifier === "DISTINCT" ||
            c.orderBy ||
            c.withinGroup ||
            (!pg && name === "group_concat"))
        )
          fail(
            "INVALID_WINDOW",
            "does not support ordered or distinct aggregation over a window",
          );
        if (c.filter) {
          const type =
            inputs[arity + (c.orderBy?.length ?? c.withinGroup?.length ?? 0)]
              .type;
          if (
            !available.some(
              (f) => f.kind === "aggregate" && acceptsArity(f, args.length),
            ) ||
            (type && model.rank(type, "boolean") < 0)
          )
            fail(
              "INVALID_FILTER",
              "requires an aggregate and a boolean filter",
            );
        }
      }
      const countDistinct =
        !pg && name === "count" && aggregate?.quantifier === "DISTINCT";
      let matches = available.filter((f) =>
        acceptsArity(f, countDistinct ? 1 : args.length),
      );
      if (!matches.length) {
        fail(
          "INVALID_ARGUMENT_COUNT",
          "has no matching signature for " + args.length + " arguments",
        );
        return;
      }
      if (pg) {
        const scores = matches.map((f) => score(f, args)),
          best = Math.max(...scores);
        if (best < 0) {
          const uncertain = args.some(
            (a) =>
              a &&
              a !== "unknown" &&
              !/^(integer|bigint|smallint|text|boolean|jsonb?|bytea|numeric|date|timestamp.*|double precision|real|uuid)$/.test(
                a,
              ),
          );
          fail(
            "ARGUMENT_TYPE_MISMATCH",
            "has no matching overload for (" +
              args.map((a) => a ?? "?").join(", ") +
              ")",
            uncertain,
          );
          return;
        }
        matches = matches.filter((_, i) => scores[i] === best);
        if (matches.some((f) => !f.extension))
          matches = matches.filter((f) => !f.extension);
      }
      const eligibility = restricted || (!pg && context === "check");
      const decisions = matches.map((f) => {
        if (context === "expression") return "allowed";
        if (f.kind !== "scalar" || f.returnsSet) return "disallowed";
        if (!eligibility) return "allowed";
        if (pg && virtual && f.extension) return "disallowed";
        return f.generated;
      });
      if (decisions.every((v) => v === "disallowed")) {
        const reason = matches.every((f) => f.kind !== "scalar" || f.returnsSet)
          ? "cannot be used as a scalar expression"
          : pg && virtual && matches.every((f) => f.extension)
            ? "is an extension function in a virtual column"
            : pg
              ? "is not immutable"
              : "is disallowed by MySQL";
        fail("DISALLOWED_" + context.toUpperCase() + "_FUNCTION", reason);
      } else if (decisions.some((v) => v !== "allowed"))
        fail(
          "UNRESOLVED_FUNCTION",
          "needs server-side overload or eligibility checks",
          true,
        );
      if (!pg) {
        if (e.kind === "Call") {
          const delta = e.args[1];
          if (
            ["date_add", "date_sub", "adddate", "subdate"].includes(name) &&
            delta?.kind === "Unary" &&
            delta.operator.startsWith("INTERVAL ")
          )
            return temporalResult(args[0], delta.operator);
          if (name === "timestampadd" && e.args[0].kind === "Literal")
            return temporalResult(args[2], e.args[0].text);
        }
        if (["row_number", "rank", "dense_rank", "ntile"].includes(name))
          return "bigint";
        if (
          ["lag", "lead", "first_value", "last_value", "nth_value"].includes(
            name,
          )
        )
          return args[0];
        if (["cume_dist", "percent_rank"].includes(name)) return "double";
        if (name === "group_concat") return "text";
        const type = mysqlCall(
          name,
          args,
          matches[0].sampleReturnType,
          model.common,
          issue,
        );
        if (["coalesce", "ifnull", "greatest", "least", "if"].includes(name))
          args.forEach((_, i) => {
            if (i || name !== "if") convert(i, type);
          });
        if (
          ["abs", "round", "ceil", "floor", "truncate"].includes(name) &&
          type === "double"
        )
          convert(0, type);
        return type;
      }
      if (["coalesce", "greatest", "least"].includes(name))
        return common(args.map((_, i) => i));
      if (name === "nullif") {
        model.operator("=", args[0], args[1], issue, restricted, convert);
        return args[0];
      }
      if (name === "current_date") return "date";
      if (name === "current_timestamp") return "timestamp with time zone";
      if (name === "localtimestamp") return "timestamp without time zone";
      if (name === "current_time") return "time with time zone";
      if (name === "localtime") return "time without time zone";
      if (matches.length === 1) {
        const match = matches[0];
        args.forEach((_, i) => {
          const p =
            match.variadic && i >= (match.parameters?.length ?? 0) - 1
              ? match.variadic
              : match.parameters?.[i];
          if (p && !p.includes("any"))
            convert(i - (e.kind === "Call" && e.extractField ? 1 : 0), p);
        });
        if (match.parameters?.includes("anycompatiblearray")) {
          const compatible = match.parameters.flatMap((p, i) =>
            p === "anycompatiblearray" || p === "anycompatible" ? [i] : [],
          );
          const element = model.common(
            compatible.map((i) =>
              match.parameters![i] === "anycompatiblearray"
                ? args[i]?.replace(/\[\]$/, "")
                : args[i],
            ),
            issue,
          );
          if (!element) return;
          for (const i of compatible)
            convert(
              i,
              match.parameters[i] === "anycompatiblearray"
                ? element + "[]"
                : element,
            );
          if (match.returns === "anycompatiblearray") return element + "[]";
          if (match.returns === "anycompatible") return element;
        }
        if (
          match.returns === "anyarray" &&
          match.parameters?.[0] === "anyelement"
        )
          return args[0] ? args[0] + "[]" : undefined;
        if (match.returns?.startsWith("any")) {
          const array = args.find((a) => a?.endsWith("[]"));
          if (match.returns.endsWith("array"))
            return array ?? (args[0] ? args[0] + "[]" : undefined);
          return array?.slice(0, -2) ?? args[0];
        }
      }
      const types = new Set(matches.map((m) => m.returns));
      if (types.size === 1 && !matches[0].returns?.startsWith("any"))
        return matches[0].returns;
    }
    const tree = visit(root);
    const type = tree.type;
    const destinationAttributes =
      standalone && options.destination
        ? settings.column(options.destination, settings.db, (code, msg, w) =>
            report(root, code, msg, undefined, w),
          )
        : column && (context === "default" || context === "generated")
          ? info.get(column)
          : undefined;
    const destination =
      destinationAttributes?.type ??
      (context === "check" && pg ? "boolean" : undefined);
    const destinationSize = destination
      ? declaredSize(
          destination,
          standalone
            ? modifiers(options.destination)
            : (column?.dataType.arguments ?? []),
          pg,
        )
      : undefined;
    const risks =
      destination && destinationSize
        ? assignmentRisks(tree, destination, destinationSize)
        : [];
    if (destinationAttributes?.domain) {
      const v = constant(root);
      const check =
        v === undefined
          ? null
          : checkDomainValue(destinationAttributes.domain, v);
      if (!check || check.valid === null) risks.push("domain-runtime-check");
      else
        for (const name of check.violations)
          risks.push("domain-violation:" + name);
    }
    if (destinationAttributes)
      settings.assignment(
        root,
        tree,
        destinationAttributes,
        context === "default",
        (code, msg, w) => report(root, code, msg, undefined, w),
        risks,
      );
    let conversion = destination
      ? model.conversion(type, destination)
      : undefined;
    if (conversion === "runtime") risks.push("value-dependent");
    if (
      pg &&
      destination &&
      root.kind === "Literal" &&
      type === "unknown" &&
      badLiteral(root.text, destinationAttributes?.domain?.base ?? destination)
    ) {
      conversion = "incompatible";
      report(root, "INVALID_LITERAL", "Invalid literal for " + destination);
    }
    if (diagnostics.length === start) {
      if (
        conversion === "incompatible" ||
        conversion === "explicit" ||
        (context === "check" && conversion === "assignment")
      )
        report(
          root,
          "DESTINATION_TYPE_MISMATCH",
          "Cannot assign " +
            type +
            " to " +
            destination +
            " without an explicit conversion",
        );
      else if (conversion === "unknown" || (!type && context !== "index"))
        report(
          root,
          "UNRESOLVED_TYPE",
          "Cannot determine expression type or assignment",
          undefined,
          true,
        );
    }
    expressions.push({
      table: standalone ? undefined : table.name.join("."),
      column: column?.name,
      context,
      type,
      destination,
      conversion,
      tree,
      risks,
      destinationSize,
      destinationAttributes,
    });
  }
  for (const d of db.domains) {
    const value: Column = {
      ...d,
      kind: "Column",
      name: "value",
      constraints: [],
    };
    validateType(d.dataType, (code, message) =>
      diagnostics.push({
        severity: "error",
        code,
        message,
        table: d.name.join("."),
        context: "column",
        start: d.dataType.start,
        end: d.dataType.end,
      }),
    );
    info.set(value, { type: initial.typeName(d.dataType) });
    for (const c of d.constraints) {
      if (c.kind === "Check")
        inspect({ name: d.name, columns: [value] }, c.tree, "check");
      if (c.kind === "Default")
        inspect({ name: d.name, columns: [] }, c.tree, "default", value);
    }
  }
  const domainExpressions = expressions.splice(0);
  if (standalone) inspect({ columns: [], name: [] }, standalone, "expression");
  // Inline indexes already appear in the table constraints. Standalone
  // unique indexes must cover MySQL partition columns as well.
  const uniqueIndexes = new Map<string[], string[][]>();
  if (!pg)
    for (const index of db.indexes) {
      if (!index.unique || index.inline) continue;
      const keys = uniqueIndexes.get(index.table) ?? [];
      keys.push(
        index.columns.flatMap((c) =>
          c.name === null || c.prefix !== undefined ? [] : [c.name],
        ),
      );
      uniqueIndexes.set(index.table, keys);
    }
  for (const t of db.tables) {
    function issue(at: Span, column?: string) {
      return (code: string, message: string, warning = false) =>
        diagnostics.push({
          severity: warning ? ("warning" as const) : ("error" as const),
          code,
          message,
          table: t.name.join("."),
          column,
          context: "column" as const,
          start: at.start,
          end: at.end,
        });
    }
    validatePartition(t, pg, db.tables, issue(t), uniqueIndexes.get(t.name));
    const parent = at(t).table(t.options, issue(t));
    for (const col of t.columns) {
      validateType(col.dataType, issue(col.dataType, col.name));
      const props = at(col).column(
        col.dataType,
        parent,
        issue(col.dataType, col.name),
      );
      columns.push({
        table: t.name,
        name: col.name,
        ...props,
        extension: col.dataType.extension,
      });
      info.set(col, props);
    }
    for (const col of t.columns)
      for (const c of col.constraints) {
        if (c.kind === "Generated")
          inspect(t, c.tree, "generated", col, c.storage !== "stored");
        if (c.kind === "Default" || c.kind === "Check")
          inspect(t, c.tree, c.kind === "Default" ? "default" : "check", col);
      }
    for (const c of t.constraints)
      if (c.kind === "Check") inspect(t, c.tree, "check");
  }
  diagnostics.push(
    ...constraintDiagnostics(db, target, info, (node) => at(node).strict),
  );
  for (const i of db.indexes) {
    const t = db.getTable(i.table);
    if (!t) continue;
    for (const p of i.columns)
      if (p.name === null) inspect(t, p.expression, "index");
      else if (pg) {
        const c = t.columns.find((col) => col.name === p.name);
        if (
          c?.constraints.some(
            (k) => k.kind === "Generated" && k.storage !== "stored",
          )
        )
          diagnostics.push({
            severity: "error",
            code: "VIRTUAL_COLUMN_INDEX",
            message: "Cannot index a PostgreSQL virtual column",
            context: "index",
            table: t.name.join("."),
            column: c.name,
            start: i.start,
            end: i.end,
          });
      }
    if (i.where) inspect(t, i.where, "index");
  }
  const unvalidatedObjects = [
    ...new Set(db.objects?.map((item) => item.object)),
  ];
  const complete =
    !unvalidatedObjects.length &&
    !diagnostics.some((d) => d.severity === "warning");
  return {
    dialect: target.dialect,
    version,
    valid: diagnostics.some((d) => d.severity === "error")
      ? false
      : complete
        ? true
        : null,
    complete,
    ...(unvalidatedObjects.length ? { unvalidatedObjects } : {}),
    columns,
    ...(domainExpressions.length ? { domainExpressions } : {}),
    expressions,
    diagnostics,
  };
}

function invalidLiteral(text: string, to: string) {
  if (!text.startsWith("'")) return false;
  const raw = text.slice(1, -1).trim();
  const bits = new Map([
    ["integer", 32],
    ["smallint", 16],
    ["bigint", 64],
  ]).get(to);
  if (bits) {
    const sign = raw[0],
      digits = raw.replace(/^[+-]/, "");
    if (
      !/^(?:[0-9](?:_?[0-9])*|0x(?:_?[a-f0-9])+|0b(?:_?[01])+|0o(?:_?[0-7])+)$/i.test(
        digits,
      )
    )
      return true;
    const n = BigInt(digits.replaceAll("_", "")) * (sign === "-" ? -1n : 1n),
      limit = 2n ** BigInt(bits - 1);
    return n < -limit || n >= limit;
  }
  if (to === "uuid") {
    const digits =
      raw.startsWith("{") && raw.endsWith("}") ? raw.slice(1, -1) : raw;
    return !/^[a-f0-9]{4}(?:-?[a-f0-9]{4}){7}$/i.test(digits);
  }
  if (to === "json" || to === "jsonb") {
    try {
      if (to === "jsonb" && /(?:^|[^\\])(?:\\\\)*\\u0000/.test(raw))
        return true;
      JSON.parse(raw.replaceAll("''", "'"));
      return false;
    } catch {
      return true;
    }
  }
  if (["numeric", "real", "double precision"].includes(to))
    return !/^[+-]?(?:nan|infinity|inf|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i.test(
      raw,
    );
  if (to === "boolean")
    return !/^(?:t(?:r(?:u(?:e)?)?)?|f(?:a(?:l(?:s(?:e)?)?)?)?|y(?:e(?:s)?)?|no?|on|off?|[01])$/i.test(
      raw,
    );
  return false;
}

function temporalResult(type: string | undefined, unit: string) {
  if (type === "date" && !/(hour|minute|second)/i.test(unit)) return "date";
  if (type === "time" && !/(day|week|month|quarter|year)/i.test(unit))
    return "time";
  return type && ["datetime", "timestamp", "time", "date"].includes(type)
    ? "datetime"
    : "varchar";
}
