import type {
  Expression,
  SelectArm,
  Subquery,
  SQLJSONOptions,
  DataType,
} from "sql-ddl-kit-types";
import type { InferenceOptions, TypedExpression } from "./validate.js";

type Field = { name?: string; type?: string };
type Relation = { name?: string; fields?: Field[]; merged?: string[] };
type Scope = {
  relations: Relation[];
  parent?: Scope;
  ctes: Map<string, Field[]>;
};
type Issue = (code: string, message: string, warning?: boolean) => void;

// Each SELECT arm has its own namespace. An unavailable relation blocks
// unqualified outer lookup because it may shadow an outer column.
export function queryScopes(
  pg: boolean,
  tables: InferenceOptions["tables"],
  normalize: (t: string | DataType) => string,
  common: (types: (string | undefined)[], issue: Issue) => string | undefined,
  visit: (e: Expression) => TypedExpression,
) {
  const key = (s: string) => (pg ? s : s.toLowerCase());
  let scope: Scope | undefined;

  function lookup(names: string[], issue: Issue): Field | undefined {
    const name = key(names.at(-1)!);
    const qualifier = names.length > 1 ? key(names.at(-2)!) : undefined;
    for (let level = scope; level; level = level.parent) {
      let found: Field | undefined;
      let matched = false;
      for (const r of level.relations) {
        if (qualifier && qualifier !== r.name) continue;
        matched = true;
        if (!r.fields) return {};
        if (!qualifier && r.merged?.includes(name)) continue;
        for (const field of r.fields) {
          if (field.name !== name) continue;
          if (found) {
            issue("AMBIGUOUS_COLUMN", "Ambiguous column " + name);
            return {};
          }
          found = field;
        }
      }
      if (found) return found;
      if (matched && qualifier) {
        issue("UNKNOWN_COLUMN", "Unknown column " + names.join("."));
        return {};
      }
    }
    if (qualifier) {
      issue("UNKNOWN_TABLE", "Unknown table qualifier " + qualifier);
      return {};
    }
  }

  function query(
    q: Subquery,
    issue: Issue,
    inputs: TypedExpression[],
    parent = scope,
    self?: Subquery["ctes"][number],
  ): Field[] {
    const saved = scope;
    const ctes = new Map(parent?.ctes);
    const base = { parent, ctes, relations: [] };
    function rename(fields: Field[], aliases: string[]) {
      if (
        aliases.length > fields.length ||
        (!pg && aliases.length && aliases.length !== fields.length)
      )
        issue("SUBQUERY_ARITY", "Alias list does not match query output");
      return fields.map((f, i) =>
        aliases[i] ? { ...f, name: key(aliases[i]) } : f,
      );
    }
    for (const c of q.ctes) {
      const fields = rename(
        query(c.query, issue, inputs, base, q.recursive ? c : undefined),
        c.columns,
      );
      if (c.search)
        fields.push({
          name: c.search.sequence,
          type: c.search.order === "DEPTH" ? "record[]" : "record",
        });
      if (c.cycle) {
        const v = c.cycle.values;
        fields.push(
          {
            name: c.cycle.mark,
            type: v
              ? common([evaluate(v.to), evaluate(v.default)], issue)
              : "boolean",
          },
          { name: c.cycle.path, type: "record[]" },
        );
      }
      ctes.set(key(c.name), fields);
    }
    function merge(left: Field[], right: Field[]) {
      if (left.length !== right.length) {
        issue(
          "SUBQUERY_ARITY",
          "Set operands must have the same number of columns",
        );
        return left;
      }
      return left.map((f, i) => ({
        name: f.name,
        type:
          !pg && f.type === right[i].type
            ? f.type
            : common([f.type, right[i].type], issue),
      }));
    }
    function evaluate(e: Expression) {
      const result = visit(e);
      inputs.push(result);
      return result.type;
    }
    function arm(a: SelectArm): Field[] {
      if (a.grouped) return query(a.grouped, issue, inputs, base);
      const relations: Relation[] = [];
      const current = (scope = { parent, ctes, relations });
      function add(
        t: NonNullable<SelectArm["from"]>,
        using?: string[],
        natural?: boolean,
      ) {
        let name = t.alias;
        let fields: Field[] | undefined;
        if ("group" in t) {
          const start = relations.length;
          add(t.group);
          joins(t.joins);
          if (!name) {
            if (using)
              for (const r of relations.slice(start))
                r.merged = [...(r.merged ?? []), ...using.map(key)];
            return;
          }
          const nested = relations.splice(start);
          if (nested.every((r) => r.fields))
            fields = rename(
              nested.flatMap((r) =>
                r.fields!.filter((f) => !f.name || !r.merged?.includes(f.name)),
              ),
              t.columns,
            );
        } else if ("name" in t) {
          name ??= t.name.at(-1);
          const table = t.name.join(".");
          if (t.name.length === 1) fields = ctes.get(key(table));
          if (!fields && tables) {
            const match = Object.keys(tables).find(
              (n) => key(n) === key(table),
            );
            if (match)
              fields = Object.entries(tables[match]).map(([n, t]) => ({
                name: key(n),
                type: normalize(t),
              }));
          }
        } else if ("query" in t) {
          fields = rename(
            query(t.query, issue, inputs, t.lateral ? current : base),
            t.columns,
          );
        } else {
          const columns: Field[] = [];
          function expand(items: NonNullable<SQLJSONOptions["tableColumns"]>) {
            for (const c of items)
              if ("nested" in c) expand(c.nested);
              else
                columns.push({
                  name: key(c.name),
                  type:
                    "type" in c ? normalize(c.type) : pg ? "integer" : "int",
                });
          }
          for (const { call, definitions } of t.functions) {
            const json = call.sqlJson?.tableColumns;
            if (json) expand(json);
            else if (definitions.length)
              for (const d of definitions)
                columns.push({ name: d.name, type: normalize(d.type) });
            else {
              const fn = call.name.at(-1)!;
              name ??= fn;
              columns.push({ name: t.alias ?? fn, type: evaluate(call) });
            }
          }
          if (t.ordinality)
            columns.push({ name: "ordinality", type: "bigint" });
          fields = rename(columns, t.columns);
        }
        if (!fields)
          issue(
            "UNRESOLVED_SUBQUERY",
            "Missing column metadata for " + name,
            true,
          );
        if (natural && fields) {
          const visible = new Set(
            relations.flatMap((r) => r.fields?.map((f) => f.name) ?? []),
          );
          using = fields.flatMap((f) =>
            f.name && visible.has(f.name) ? [f.name] : [],
          );
        }
        relations.push({
          name: name && key(name),
          fields,
          merged: using?.map(key),
        });
      }
      function joins(items: SelectArm["joins"]) {
        for (const j of items) {
          add(j.table, j.using, j.natural);
          if (j.on) evaluate(j.on);
        }
      }
      if (a.from) add(a.from);
      joins(a.joins);
      const fields: Field[] = [];
      for (const { expression: e, alias, wildcard } of a.items) {
        if (e.kind === "Literal" && e.text === "*") {
          const selected = wildcard
            ? relations.filter((r) => r.name === key(wildcard.at(-1)!))
            : relations;
          if (!selected.length)
            issue("UNKNOWN_TABLE", "No matching table for wildcard");
          for (const r of selected)
            for (const f of r.fields ?? [])
              if (wildcard || !f.name || !r.merged?.includes(f.name))
                fields.push(f);
          continue;
        }
        const name =
          alias ??
          (e.kind === "Reference" || (pg && e.kind === "Call")
            ? e.name.at(-1)
            : undefined);
        fields.push({ name: name && key(name), type: evaluate(e) });
      }
      if (a.where) evaluate(a.where);
      if (a.values) {
        for (const [i, f] of fields.entries())
          f.name = "column" + (pg ? i + 1 : i);
        return a.values.slice(1).reduce(
          (row, v) =>
            merge(
              row,
              v.map((e) => ({ type: evaluate(e) })),
            ),
          fields,
        );
      }
      return fields;
    }
    let fields = arm(q.select);
    if (self) ctes.set(key(self.name), rename(fields, self.columns));
    for (const op of q.setOperations) fields = merge(fields, arm(op.select));
    scope = saved;
    if (pg)
      return fields.map((f) =>
        f.type === "unknown" || f.type === "null" ? { ...f, type: "text" } : f,
      );
    return fields;
  }
  return { lookup, query };
}
