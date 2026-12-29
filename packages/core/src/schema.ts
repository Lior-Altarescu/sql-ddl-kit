import type { Schema } from "sql-ddl-kit-types";
export type { DependencyGraph, Schema } from "sql-ddl-kit-types";
import { tokenize } from "./lexer.js";
import { children, buildDependencies } from "./dependencies.js";
import { updateIdentityOptions } from "./dialects/postgres-identity.js";
import { parse } from "./parser/statements.js";
import type {
  SetSession,
  AlterAction,
  ColumnPosition,
  CreateDomain,
  CreateSequence,
  CreateView,
  CreateTable,
  CreateIndex,
  Constraint,
  Column,
  CreateEnum,
} from "./ast.js";
import type { Expression } from "./parser/expression.js";
import type { Target } from "./dialects/index.js";
const key = (name: string[]) => JSON.stringify(name);
const constraints = (t: CreateTable) => [
  ...t.constraints,
  ...t.columns.flatMap((c) => c.constraints),
];
// PostgreSQL merges equivalent PRIMARY KEY and UNIQUE definitions into
// one index during CREATE TABLE. Separate ALTER statements keep both.
function mergeUniqueKeys(table: CreateTable) {
  const shape = (c: Extract<Constraint, { kind: "Unique" | "PrimaryKey" }>) =>
    JSON.stringify([c.columns, !!c.deferrable, !!c.initiallyDeferred]);
  const seen = new Map<string, Constraint>();
  const all = constraints(table);
  for (const c of all) if (c.kind === "PrimaryKey") seen.set(shape(c), c);
  const keep = (c: Constraint) => {
    if (c.kind !== "Unique") return true;
    const id = shape(c);
    const prior = seen.get(id);
    if (!prior) {
      seen.set(id, c);
      return true;
    }
    if (!prior.name && c.name) prior.name = c.name;
    return false;
  };
  for (const column of table.columns)
    column.constraints = column.constraints.filter(keep);
  table.constraints = table.constraints.filter(keep);
}
function* references(e: Expression): Generator<string[]> {
  if (e.kind === "Reference") yield e.name;
  else for (const child of children(e)) yield* references(child);
}
function renameRef(e: Expression, from: string, to: string) {
  for (const name of references(e))
    if (name.at(-1) === from) name[name.length - 1] = to;
}
function indexUses(index: CreateIndex, name: string) {
  const depends = (e: Expression) =>
    Array.from(references(e)).some((ref) => ref.at(-1) === name);
  return (
    !!index.include?.includes(name) ||
    index.columns.some((c) =>
      c.name === null ? depends(c.expression) : c.name === name,
    ) ||
    !!(index.where && depends(index.where))
  );
}

export function buildSchema(sql: string, target: Target): Schema {
  const sessionChanges: SetSession[] = [];
  const extensions = new Set(
    target.dialect === "postgresql" ? target.extensions : [],
  );
  const domains = new Map<string, CreateDomain>(),
    sequences = new Map<string, CreateSequence>(),
    views = new Map<string, CreateView>();
  const tables = new Map<string, CreateTable>(),
    indexes: CreateIndex[] = [],
    types = new Map<string, CreateEnum>();
  // Explicit indexes share their owning table's canonical name array.
  const byTable = new Map<string[], Map<string, CreateIndex>>();
  function removeIndex(i: number) {
    const [index] = indexes.splice(i, 1);
    byTable.get(index.table)!.delete(key(index.name));
  }
  const pg = target.dialect === "postgresql";
  // MySQL 8.4 parses inline REFERENCES but only enforces table-level FKs.
  function removeIgnoredReferences(column: Column) {
    column.constraints = column.constraints.filter(
      (c) => c.kind !== "ForeignKey",
    );
  }
  const namespaces = new Set<string>();
  let search: string[] = [];
  const creationName = (name: string[]) =>
    search.length && name.length === 1 ? [search[0], ...name] : name;
  function lookup<T>(objects: Map<string, T>, name: string[]): T | undefined {
    if (!pg) return objects.get(key(name));
    if (name.length === 2 && name[0] === "public")
      return objects.get(key(name)) ?? objects.get(key([name[1]]));
    if (name.length > 1) return objects.get(key(name));
    for (const schema of search.length ? search : ["public"]) {
      const object =
        objects.get(key([schema, name[0]])) ??
        (schema === "public" ? objects.get(key(name)) : undefined);
      if (object) return object;
    }
  }
  const getTable = (name: string | string[]) =>
    lookup(tables, typeof name === "string" ? [name] : name);
  function foreignTarget(c: Constraint) {
    if (c.kind === "ForeignKey") c.table = getTable(c.table)?.name ?? c.table;
  }
  function childrenOf(t: CreateTable) {
    return [...tables.values()].filter(
      (child) =>
        child.partitionOf && key(child.partitionOf.parent) === key(t.name),
    );
  }
  function requireTable(name: string[]) {
    const t = getTable(name);
    if (!t) throw new Error("Unknown table " + name.join("."));
    return t;
  }
  function rename(t: CreateTable, to: string[]) {
    if (to.length === 1 && t.name.length > 1)
      to = [...t.name.slice(0, -1), ...to];
    if (getTable(to)) throw new Error("Duplicate table " + to.join("."));
    const old = key(t.name);
    byTable.set(to, byTable.get(t.name)!);
    byTable.delete(t.name);
    for (const child of childrenOf(t)) child.partitionOf!.parent = to;
    for (const view of views.values())
      if (key(view.from) === old) view.from = to;
    for (const index of indexes) if (key(index.table) === old) index.table = to;
    for (const other of tables.values())
      for (const c of constraints(other))
        if (c.kind === "ForeignKey" && key(c.table) === old) c.table = to;
    tables.delete(old);
    t.name = to;
    tables.set(key(to), t);
  }
  function renameColumn(t: CreateTable, col: Column, to: string) {
    if (t.columns.some((c) => c.name === to))
      throw new Error("Duplicate column " + to);
    const from = col.name,
      replace = (n: string) => (n === from ? to : n);
    // MySQL error 3959. Unlike PostgreSQL it cannot retarget a CHECK
    // during CHANGE COLUMN or RENAME COLUMN.
    if (
      !pg &&
      constraints(t).some(
        (c) =>
          c.kind === "Check" &&
          Array.from(references(c.tree)).some(
            (ref) => ref.at(-1)!.toLowerCase() === from.toLowerCase(),
          ),
      )
    ) {
      throw new Error(
        "MySQL cannot rename column " +
          from +
          " referenced by a CHECK constraint",
      );
    }
    col.name = to;
    for (const expr of [
      ...(t.partitionBy?.keys ?? []),
      ...(t.partitionBy?.subpartition?.keys ?? []),
    ])
      renameRef(expr, from, to);
    for (const view of views.values())
      if (key(view.from) === key(t.name)) {
        for (const name of view.columns)
          if (name.at(-1) === from) name[name.length - 1] = to;
        if (view.where) renameRef(view.where, from, to);
      }
    for (const c of constraints(t)) {
      if ("columns" in c) c.columns = c.columns.map(replace);
      if ("parts" in c && c.parts)
        for (const part of c.parts)
          if (part.name === null) renameRef(part.expression, from, to);
          else part.name = replace(part.name);
      if ("tree" in c) renameRef(c.tree, from, to);
    }
    for (const other of tables.values())
      for (const c of constraints(other))
        if (c.kind === "ForeignKey" && key(c.table) === key(t.name))
          c.references = c.references.map(replace);
    for (const i of indexes)
      if (key(i.table) === key(t.name)) {
        for (const c of i.columns)
          if (c.name === null) renameRef(c.expression, from, to);
          else c.name = replace(c.name);
        if (i.include) i.include = i.include.map(replace);
        if (i.where) renameRef(i.where, from, to);
      }
  }
  const inferredNames = new WeakSet<Constraint>();
  function nameInlineIndexes(t: CreateTable) {
    const used = new Set<string>(["primary"]);
    for (const c of t.constraints)
      if (c.kind === "Index" && c.indexName)
        used.add(c.indexName.toLowerCase());
    for (const c of t.constraints) {
      if (c.kind !== "Index" || c.indexName) continue;
      const base =
        c.parts?.[0].name === null ? "functional_index" : c.columns[0];
      let candidate = base;
      for (let n = 2; used.has(candidate.toLowerCase()); n++) {
        const suffix = "_" + n;
        candidate = base.slice(0, 64 - suffix.length) + suffix;
      }
      inferredNames.add(c);
      c.indexName = candidate;
      used.add(candidate.toLowerCase());
    }
  }
  function removeConstraint(t: CreateTable, c: Constraint) {
    t.constraints = t.constraints.filter((x) => x !== c);
    for (const col of t.columns)
      col.constraints = col.constraints.filter((x) => x !== c);
  }
  function cascadeViews(name: string[], cascade: boolean, column?: string) {
    for (const [id, v] of views) {
      if (key(v.from) !== key(name)) continue;
      if (
        column &&
        v.columns.length &&
        !v.columns.some((c) => c.at(-1) === column) &&
        !(v.where && uses(v.where, column))
      )
        continue;
      if (!cascade) throw new Error("Dependent view " + v.name.join("."));
      views.delete(id);
      cascadeViews(v.name, true);
    }
  }
  function dropReferences(
    parent: CreateTable,
    cascade: boolean,
    column?: string | string[],
    alsoDropping?: Set<CreateTable>,
  ) {
    const primary = constraints(parent).find((k) => k.kind === "PrimaryKey");
    for (const t of tables.values()) {
      if (alsoDropping?.has(t)) continue;
      for (const c of constraints(t)) {
        if (c.kind !== "ForeignKey" || key(c.table) !== key(parent.name))
          continue;
        const cols = c.references.length
          ? c.references
          : primary?.kind === "PrimaryKey"
            ? primary.columns
            : [];
        if (
          Array.isArray(column)
            ? key(column) !== key(cols)
            : column && !cols.includes(column)
        )
          continue;
        if (!cascade && (t !== parent || Array.isArray(column) || !pg))
          throw new Error("Dependent foreign key on " + t.name.join("."));
        removeConstraint(t, c);
      }
    }
  }
  function removeTables(removing: Set<CreateTable>, cascade: boolean) {
    for (const t of removing)
      for (const child of childrenOf(t)) removing.add(child);
    for (const t of removing) {
      if (pg) cascadeViews(t.name, cascade);
      dropReferences(t, cascade, undefined, removing);
      tables.delete(key(t.name));
      for (let i = indexes.length - 1; i >= 0; i--)
        if (key(indexes[i].table) === key(t.name)) removeIndex(i);
      byTable.delete(t.name);
    }
  }
  function uses(e: Expression, name: string) {
    return Array.from(references(e)).some((ref) => ref.at(-1) === name);
  }
  function removeColumn(t: CreateTable, col: Column, cascade: boolean) {
    const name = col.name;
    if (
      [
        ...(t.partitionBy?.keys ?? []),
        ...(t.partitionBy?.subpartition?.keys ?? []),
      ].some((e) => uses(e, name))
    )
      throw new Error("Cannot drop partition key " + name);
    if (pg) cascadeViews(t.name, cascade, name);
    else
      for (const c of constraints(t)) {
        if (c.kind === "ForeignKey" && c.columns.includes(name))
          throw new Error("Dependent foreign key " + c.name);
        if (
          c.kind === "Check" &&
          uses(c.tree, name) &&
          Array.from(references(c.tree)).some((r) => r.at(-1) !== name)
        )
          throw new Error("Dependent check " + c.name);
      }
    dropReferences(t, cascade, name);
    t.columns = t.columns.filter((c) => c !== col);
    for (const other of t.columns) {
      if (
        !other.constraints.some(
          (c) => c.kind === "Generated" && uses(c.tree, name),
        )
      )
        continue;
      if (!cascade) throw new Error("Dependent generated column " + other.name);
      removeColumn(t, other, true);
    }
    for (const c of constraints(t)) {
      if (c.kind === "Check" && uses(c.tree, name)) removeConstraint(t, c);
      if (!("columns" in c)) continue;
      if (
        c.kind === "Index" &&
        c.parts?.some((p) => p.name === null && uses(p.expression, name))
      )
        throw new Error("Dependent functional index " + c.indexName);
      if (!c.columns.includes(name)) continue;
      if (!pg && c.kind !== "ForeignKey" && c.columns.length > 1) {
        c.columns = c.columns.filter((x) => x !== name);
        if ("parts" in c && c.parts)
          c.parts = c.parts.filter((p) => p.name !== name);
      } else removeConstraint(t, c);
    }
    for (let i = indexes.length - 1; i >= 0; i--) {
      const index = indexes[i];
      if (key(index.table) !== key(t.name) || !indexUses(index, name)) continue;
      if (
        !pg &&
        index.columns.some((p) => p.name === null && uses(p.expression, name))
      )
        throw new Error("Dependent functional index " + index.name);
      if (!pg && index.columns.length > 1)
        index.columns = index.columns.filter((p) => p.name !== name);
      else removeIndex(i);
    }
  }
  function positionColumn(
    t: CreateTable,
    col: Column,
    position?: ColumnPosition,
  ) {
    if (!position) return;
    t.columns.splice(t.columns.indexOf(col), 1);
    const after =
      "first" in position
        ? -1
        : t.columns.findIndex((c) => c.name === position.after);
    if ("after" in position && after < 0)
      throw new Error("Unknown column " + position.after);
    t.columns.splice(after + 1, 0, col);
  }
  function alterIndex(t: CreateTable, name: string, to?: string | boolean) {
    const explicit = indexes.filter((i) => key(i.table) === key(t.name));
    const find = (n: string) =>
      explicit.find((i) => i.name[0].toLowerCase() === n.toLowerCase()) ??
      t.constraints.find(
        (c) =>
          c.kind === "Index" && c.indexName?.toLowerCase() === n.toLowerCase(),
      );
    const index = find(name);
    if (!index) throw new Error("Unknown index " + name);
    if (typeof to === "boolean") {
      if (index.kind === "CreateIndex" || index.kind === "Index") {
        if (to) index.invisible = true;
        else delete index.invisible;
      }
    } else if (to !== undefined) {
      if (find(to)) throw new Error("Duplicate index " + to);
      if (index.kind === "CreateIndex") {
        const local = byTable.get(t.name)!;
        local.delete(key(index.name));
        index.name = [to];
        local.set(key(index.name), index);
      }
      if (index.kind === "Index") {
        inferredNames.delete(index);
        index.indexName = to;
      }
    } else if (index.kind === "CreateIndex")
      removeIndex(indexes.indexOf(index));
    else removeConstraint(t, index);
  }
  for (const s of parse(sql, target)) {
    switch (s.kind) {
      case "SetSession":
        sessionChanges.push(s);
        if (s.key === "search_path")
          search = (s.schemas ?? []).filter(
            (n) => n !== "$user" && n !== "pg_catalog",
          );
        break;
      case "CreateExtension":
        if (!s.ifNotExists && extensions.has(s.name))
          throw new Error("Duplicate extension " + s.name);
        extensions.add(s.name);
        break;
      case "AlterExtension":
        if (!extensions.has(s.name))
          throw new Error("Unknown extension " + s.name);
        break;
      case "DropExtension":
        if (!extensions.delete(s.name) && !s.ifExists)
          throw new Error("Unknown extension " + s.name);
        break;
      case "CreateTable":
        s.name = creationName(s.name);
        if (target.version === "8.4")
          s.columns.forEach(removeIgnoredReferences);
        if (s.mysqlLike) {
          const from = requireTable(s.mysqlLike);
          if (
            from.partitionBy ||
            byTable.get(from.name)!.size ||
            constraints(from).some((c) => c.kind === "Check")
          )
            throw Error(
              "CREATE TABLE LIKE requires an unpartitioned source with inline keys and no checks",
            );
          const keep = (c: Constraint) => c.kind !== "ForeignKey";
          s.columns = structuredClone(from.columns);
          for (const col of s.columns)
            col.constraints = col.constraints.filter(keep);
          s.constraints = structuredClone(from.constraints.filter(keep));
          s.options = { ...from.options };
          delete s.options.AUTO_INCREMENT;
          delete s.mysqlLike;
        }
        if (s.likeWithDefaultsAndConstraints) {
          const source = requireTable(s.likeWithDefaultsAndConstraints);
          const columns = structuredClone(source.columns);
          for (const c of columns)
            c.constraints = c.constraints.filter((k) =>
              ["Check", "NotNull", "Generated", "Default"].includes(k.kind),
            );
          s.columns.unshift(...columns);
          s.constraints.unshift(
            ...structuredClone(
              source.constraints.filter((c) => c.kind === "Check"),
            ),
          );
          delete s.likeWithDefaultsAndConstraints;
        }
        if (s.partitionOf) {
          const parent = getTable(s.partitionOf.parent);
          if (parent) {
            s.partitionOf.parent = parent.name;
            s.columns = structuredClone(parent.columns);
            s.constraints = structuredClone(parent.constraints);
            for (const local of s.partitionOverrides ?? []) {
              const c = structuredClone(local.constraint);
              if (local.column === undefined) s.constraints.push(c);
              else {
                const col = s.columns.find((col) => col.name === local.column);
                if (!col)
                  throw new Error("Unknown partition column " + local.column);
                if (c.kind === "Default" || c.kind === "NotNull")
                  col.constraints = col.constraints.filter(
                    (k) => k.kind !== c.kind,
                  );
                col.constraints.push(c);
              }
            }
          }
        }
        if (getTable(s.name)) {
          if (s.ifNotExists) break;
          throw new Error("Duplicate table " + s.name);
        }
        if (target.dialect === "mysql") nameInlineIndexes(s);
        else if (!s.partitionOf) mergeUniqueKeys(s);
        tables.set(key(s.name), s);
        byTable.set(s.name, new Map());
        for (const c of constraints(s)) foreignTarget(c);
        break;
      case "DropTable": {
        const removing = new Set<CreateTable>();
        for (const name of s.names) {
          const t = s.ifExists ? getTable(name) : requireTable(name);
          if (t) removing.add(t);
        }
        removeTables(removing, pg && s.behavior?.toUpperCase() === "CASCADE");
        break;
      }
      case "RenameTable":
        rename(requireTable(s.name), s.to);
        break;
      case "AttachIndexPartition": {
        // Index names are schema-scoped. Key constraints own their backing indexes.
        const resolve = (name: string[]) => {
          const ns = name.at(-2) ?? search[0] ?? "public";
          for (const t of tables.values()) {
            if ((t.name.at(-2) ?? "public") !== ns) continue;
            const obj =
              byTable.get(t.name)!.get(key([name.at(-1)!])) ??
              t.constraints.find(
                (c) =>
                  c.name === name.at(-1) &&
                  (c.kind === "PrimaryKey" || c.kind === "Unique"),
              );
            if (
              obj &&
              (obj.kind === "CreateIndex" ||
                obj.kind === "PrimaryKey" ||
                obj.kind === "Unique")
            )
              return { t, obj };
          }
          throw Error("Unknown partition index " + name.join("."));
        };
        const parent = resolve(s.name),
          child = resolve(s.child);
        if (
          !child.t.partitionOf ||
          getTable(child.t.partitionOf.parent) !== parent.t ||
          child.obj.attachedTo
        )
          throw Error("Invalid partition index attachment");
        child.obj.attachedTo = [...parent.t.name.slice(0, -1), s.name.at(-1)!];
        break;
      }
      case "CreateIndex": {
        const table = requireTable(s.table);
        s.table = table.name;
        if (!s.name.length) {
          const base = [
            s.table.at(-1),
            ...s.columns.map((c) => c.name ?? "expr"),
            "idx",
          ].join("_");
          let name = base;
          for (let i = 1; indexes.some((index) => index.name[0] === name); i++)
            name = base + i;
          s.name = [name];
        }
        for (const c of s.columns)
          if (
            c.name !== null &&
            !table.columns.some((col) => col.name === c.name)
          )
            throw new Error("Unknown column " + c.name);
        if (s.include) {
          const used = new Set(s.columns.map((c) => c.name));
          for (const name of s.include) {
            if (used.has(name) || !table.columns.some((c) => c.name === name))
              throw new Error("Invalid included column " + name);
            used.add(name);
          }
        }
        if (byTable.get(s.table)!.has(key(s.name))) {
          if (s.ifNotExists) break;
          throw new Error("Duplicate index " + s.name);
        }
        delete s.concurrently;
        delete s.algorithm;
        delete s.lock;
        indexes.push(s);
        byTable.get(s.table)!.set(key(s.name), s);
        break;
      }
      case "DropIndex": {
        const namespaces =
          s.name.length === 2
            ? [s.name[0]]
            : pg
              ? search.length
                ? search
                : ["public"]
              : [""];
        let i = -1;
        for (const schema of namespaces) {
          i = indexes.findIndex(
            (index) =>
              index.name.at(-1) === s.name.at(-1) &&
              (!pg || schema === (index.table.at(-2) ?? "public")) &&
              (!s.table || key(index.table) === key(s.table)),
          );
          if (i >= 0) break;
        }
        if (i >= 0) {
          const index = indexes[i];
          removeIndex(i);
          if (index.only) {
            const name = key([...index.table.slice(0, -1), ...index.name]);
            for (let j = indexes.length - 1; j >= 0; j--)
              if (indexes[j].attachedTo && key(indexes[j].attachedTo!) === name)
                removeIndex(j);
          }
        } else if (s.table) {
          const table = requireTable(s.table);
          s.table = table.name;
          const pos = table.constraints.findIndex(
            (c) => c.kind === "Index" && c.indexName === s.name[0],
          );
          if (pos >= 0) table.constraints.splice(pos, 1);
          else if (!s.ifExists) throw new Error("Unknown index " + s.name);
        } else if (!s.ifExists) throw new Error("Unknown index " + s.name);
        break;
      }
      case "CreateDomain":
        s.name = creationName(s.name);
        domains.set(key(s.name), s);
        break;
      case "AlterSequence": {
        const seq = lookup(sequences, s.name);
        if (!seq) throw new Error("Unknown sequence " + s.name.join("."));
        const optionKey = (raw: string) => {
          const words = tokenize(raw, target);
          return words[
            words[0].text.toUpperCase() === "NO" ? 1 : 0
          ].text.toUpperCase();
        };
        const keys = new Set(s.options.map(optionKey));
        if (keys.size !== s.options.length)
          throw new Error("Duplicate sequence option");
        seq.options = [
          ...seq.options.filter((o) => !keys.has(optionKey(o))),
          ...s.options,
        ];
        break;
      }
      case "CreateSequence":
        s.name = creationName(s.name);
        if (!s.ifNotExists || !sequences.has(key(s.name)))
          sequences.set(key(s.name), s);
        break;
      case "CreateView":
        s.name = creationName(s.name);
        s.from =
          getTable(s.from)?.name ?? lookup(views, s.from)?.name ?? s.from;
        views.set(key(s.name), s);
        break;
      case "DropSequence":
        sequences.delete(key(lookup(sequences, s.name)?.name ?? s.name));
        break;
      case "DropDomain":
        domains.delete(key(lookup(domains, s.name)?.name ?? s.name));
        break;
      case "DropView": {
        const name = lookup(views, s.name)?.name ?? s.name;
        if (pg) cascadeViews(name, s.behavior?.toUpperCase() === "CASCADE");
        views.delete(key(name));
        break;
      }
      case "AddEnumValue": {
        const type = lookup(types, s.name);
        if (!type || type.values.includes(s.value))
          throw new Error("Unknown enum or duplicate label");
        const at = s.before
          ? type.values.indexOf(s.before)
          : type.values.length;
        if (at < 0) throw new Error("Unknown enum position");
        type.values.splice(at, 0, s.value);
        break;
      }
      case "CreateEnum":
        s.name = creationName(s.name);
        types.set(key(s.name), s);
        break;
      case "DropType":
        types.delete(key(lookup(types, s.name)?.name ?? s.name));
        break;
      case "Truncate":
        break;
      case "CreateDatabase":
      case "CreateSchema":
        namespaces.add(s.name);
        break;
      case "DropDatabase":
      case "DropSchema": {
        const owns = (obj: { name: string[] }) =>
          obj.name.length === 2 && obj.name[0] === s.name;
        const removing = new Set([...tables.values()].filter(owns));
        const groups = [views, sequences, types, domains];
        const cascade = !pg || s.behavior?.toUpperCase() === "CASCADE";
        if (
          !cascade &&
          (removing.size || groups.some((g) => [...g.values()].some(owns)))
        )
          throw new Error("Schema is not empty " + s.name);
        for (const group of groups)
          for (const [id, o] of group)
            if (owns(o)) {
              group.delete(id);
              if (o.kind === "CreateView") cascadeViews(o.name, true);
            }
        removeTables(removing, pg && cascade);
        namespaces.delete(s.name);
        search = search.filter((n) => n !== s.name);
        break;
      }
      case "AlterTable": {
        if (s.ifExists && !getTable(s.name)) break;
        const t = requireTable(s.name);
        if (s.partitionLink) {
          const child = requireTable(s.partitionLink.child);
          const bound = s.partitionLink.bound;
          if (!t.partitionBy) throw new Error("Expected a partitioned parent");
          if (bound) {
            if (child.partitionOf || child === t || childrenOf(child).length)
              throw new Error("Expected a detached leaf partition");
            if (
              bound.kind !== "default" &&
              bound.kind !== t.partitionBy.strategy
            )
              throw new Error("Incompatible partition strategy");
            // PostgreSQL matches columns by name, ignoring the physical order
            // and declared array bounds. Typmods and nullability still matter.
            const columns = new Map(child.columns.map((c) => [c.name, c]));
            const typeKey = ({ dataType: d }: Column) =>
              JSON.stringify([
                d.name.includes('"') ? d.name : d.name.toLowerCase(),
                d.arguments,
                d.modifiers.map((m) => (m.includes('"') ? m : m.toLowerCase())),
                d.dimensions.length > 0,
              ]);
            const required = (c: Column) =>
              c.constraints.some((k) => k.kind === "NotNull");
            if (
              t.columns.length !== child.columns.length ||
              t.columns.some((parent) => {
                const leaf = columns.get(parent.name);
                return (
                  !leaf ||
                  typeKey(parent) !== typeKey(leaf) ||
                  (required(parent) && !required(leaf))
                );
              })
            )
              throw new Error("Incompatible partition columns");
            for (const fk of t.constraints)
              if (fk.kind === "ForeignKey")
                child.constraints.push(structuredClone(fk));
            child.partitionOf = { parent: t.name, bound };
          } else {
            if (
              !child.partitionOf ||
              key(child.partitionOf.parent) !== key(t.name)
            )
              throw new Error("Not a partition of this parent");
            delete child.partitionOf;
          }
          continue;
        }
        if (s.options) {
          if (!pg && s.options.CHARSET && !s.options.COLLATE)
            delete t.options.COLLATE;
          Object.assign(t.options, s.options);
          if (!pg && t.options.ROW_FORMAT?.toUpperCase() === "DEFAULT")
            delete t.options.ROW_FORMAT;
        }
        if (s.addPartitions) {
          const by = t.partitionBy;
          if (
            by?.strategy !== "list" ||
            !by.partitions ||
            by.subpartition ||
            by.columns
          )
            throw new Error("Expected simple LIST partitioning");
          by.partitions.push(...s.addPartitions);
          if (by.count !== undefined) by.count += s.addPartitions.length;
        }
        if (s.partitionBy === null) delete t.partitionBy;
        else if (s.partitionBy) t.partitionBy = s.partitionBy;
        const pending: { t: CreateTable; a: AlterAction }[] = s.actions.map(
          (a) => ({ t, a }),
        );
        for (const { t, a } of pending) {
          if (a.kind === "SetSchema") {
            rename(t, [a.schema, t.name.at(-1)!]);
            continue;
          }
          if (a.kind === "RenameTable") {
            rename(t, a.to);
            continue;
          }
          if (!s.only)
            for (const child of childrenOf(t))
              pending.push({ t: child, a: structuredClone(a) });
          if (a.kind === "AlterIndexVisibility") {
            alterIndex(t, a.name, a.invisible);
            continue;
          }
          if (a.kind === "RenameIndex") {
            alterIndex(t, a.name, a.to);
            continue;
          }
          if (a.kind === "DropKey") {
            if (a.key === "INDEX") alterIndex(t, a.name);
            else {
              const c = constraints(t).find((c) =>
                a.key === "PRIMARY KEY"
                  ? c.kind === "PrimaryKey"
                  : c.name === a.name &&
                    c.kind === (a.key === "CHECK" ? "Check" : "ForeignKey"),
              );
              if (!c) throw new Error("Unknown constraint " + a.name);
              if (c.kind === "PrimaryKey") dropReferences(t, false, c.columns);
              removeConstraint(t, c);
            }
            continue;
          }
          if (
            a.kind === "RenameConstraint" ||
            a.kind === "ValidateConstraint"
          ) {
            const c = constraints(t).find((c) => c.name === a.name);
            if (!c) throw new Error("Unknown constraint " + a.name);
            if (a.kind === "RenameConstraint") {
              if (constraints(t).some((c) => c.name === a.to))
                throw new Error("Duplicate constraint " + a.to);
              c.name = a.to;
            } else delete c.notValid;
            continue;
          }
          if (a.kind === "AddConstraint") {
            const c = a.constraint;
            if (
              (c.kind === "PrimaryKey" || c.kind === "Unique") &&
              c.usingIndex
            ) {
              // PostgreSQL transfers ownership of the index to the constraint.
              const idx = byTable.get(t.name)!.get(key([c.usingIndex]));
              if (
                !idx ||
                !idx.unique ||
                idx.include ||
                idx.where ||
                idx.options ||
                (idx.method && idx.method !== "btree")
              )
                throw new Error(
                  "Expected a plain unique index " + c.usingIndex,
                );
              c.columns = idx.columns.map((part) => {
                if (
                  part.name === null ||
                  part.nulls === "FIRST" ||
                  part.operatorClass ||
                  part.order?.toUpperCase() === "DESC"
                )
                  throw new Error(
                    "USING INDEX requires plain ascending columns",
                  );
                return part.name;
              });
              c.name ??= c.usingIndex;
              delete c.usingIndex;
              removeIndex(indexes.indexOf(idx));
            }
            foreignTarget(a.constraint);
            t.constraints.push(a.constraint);
            if (target.dialect === "mysql") nameInlineIndexes(t);
            continue;
          }
          if (a.kind === "DropConstraint") {
            const c = constraints(t).find((c) => c.name === a.name);
            if (!c) {
              if (a.ifExists) continue;
              throw new Error("Unknown constraint " + a.name);
            }
            if (c.kind === "PrimaryKey" || c.kind === "Unique")
              dropReferences(
                t,
                pg && a.behavior?.toUpperCase() === "CASCADE",
                c.columns,
              );
            removeConstraint(t, c);
            continue;
          }
          if (target.version === "8.4" && "column" in a)
            removeIgnoredReferences(a.column);
          const name =
            a.kind === "ChangeColumn"
              ? a.name
              : "column" in a
                ? a.column.name
                : a.name;
          const col = t.columns.find((c) => c.name === name);
          if (a.kind === "AddColumn") {
            if (!col) {
              t.columns.push(a.column);
              for (const c of a.column.constraints) foreignTarget(c);
              positionColumn(t, a.column, a.position);
            } else if (!a.ifNotExists)
              throw new Error("Duplicate column " + name);
            continue;
          }
          if (!col) {
            if (a.kind === "DropColumn" && a.ifExists) continue;
            throw new Error("Unknown column " + name);
          }
          switch (a.kind) {
            case "AddIdentity":
              if (
                col.constraints.some((c) =>
                  ["Generated", "Default", "Identity"].includes(c.kind),
                )
              )
                throw new Error("Conflicting generation or default on " + name);
              col.constraints.push(a.identity);
              break;
            case "SetIdentity": {
              const identity = col.constraints.find(
                (c) => c.kind === "Identity",
              );
              if (!identity) throw new Error("Missing Identity on " + name);
              if (a.generation) identity.generation = a.generation;
              identity.options = updateIdentityOptions(
                identity.options,
                a.options,
                target,
              );
              break;
            }
            case "SetExpression": {
              const generated = col.constraints.find(
                (c) => c.kind === "Generated",
              );
              if (!generated) throw new Error("Missing Generated on " + name);
              Object.assign(generated, {
                tree: a.tree,
                expression: a.expression,
                start: a.start,
                end: a.end,
              });
              break;
            }
            case "DropExpression":
            case "DropIdentity": {
              const kind =
                a.kind === "DropExpression" ? "Generated" : "Identity";
              if (!a.ifExists && !col.constraints.some((c) => c.kind === kind))
                throw new Error("Missing " + kind + " on " + name);
              col.constraints = col.constraints.filter((c) => c.kind !== kind);
              break;
            }
            case "ChangeColumn":
            case "ModifyColumn":
              if (a.column.name !== name) renameColumn(t, col, a.column.name);
              // MySQL retains keys and CHECK constraints on MODIFY and CHANGE.
              for (const c of col.constraints)
                if (c.kind === "Check") a.column.constraints.push(c);
                else if (
                  (c.kind === "PrimaryKey" || c.kind === "Unique") &&
                  !a.column.constraints.some((k) => k.kind === c.kind)
                )
                  a.column.constraints.push(c);
              t.columns[t.columns.indexOf(col)] = a.column;
              positionColumn(t, a.column, a.position);
              break;
            case "DropColumn":
              removeColumn(
                t,
                col,
                pg && a.behavior?.toUpperCase() === "CASCADE",
              );
              break;
            case "RenameColumn":
              renameColumn(t, col, a.to);
              break;
            case "AlterType":
              col.dataType = a.dataType;
              break;
            case "SetDefault":
            case "DropDefault":
              col.constraints = col.constraints.filter(
                (c) => c.kind !== "Default",
              );
              if (a.kind === "SetDefault")
                col.constraints.push({
                  kind: "Default",
                  start: a.start,
                  end: a.end,
                  tree: a.tree,
                  expression: sql.slice(a.tree.start.offset, a.tree.end.offset),
                });
              break;
            case "SetNotNull":
            case "DropNotNull":
              col.constraints = col.constraints.filter(
                (c) => c.kind !== "NotNull" && c.kind !== "Null",
              );
              if (a.kind === "SetNotNull")
                col.constraints.push({
                  kind: "NotNull",
                  start: a.start,
                  end: a.end,
                });
          }
        }
      }
    }
  }
  const result = [...tables.values()];
  // Inline indexes remain in the table AST. Project them after all renames and drops.
  const inline: CreateIndex[] = [];
  for (const table of result)
    for (const c of table.constraints) {
      if (c.kind !== "Index" || !c.indexName) continue;
      inline.push({
        kind: "CreateIndex",
        inline: true,
        start: c.start,
        end: c.end,
        table: table.name,
        name: [c.indexName],
        ...(inferredNames.has(c) &&
          c.unique &&
          !c.name && { inferredName: true }),
        ifNotExists: false,
        unique: c.unique,
        ...(c.fulltext && { fulltext: true }),
        ...(c.spatial && { spatial: true }),
        ...(c.parser && { parser: c.parser }),
        ...(c.mysqlBtree && { mysqlBtree: true }),
        ...(c.indexComment && { indexComment: c.indexComment }),
        ...(c.invisible && { invisible: true }),
        columns: c.parts ?? c.columns.map((name) => ({ name, order: null })),
      });
    }
  const relationships = result.flatMap((t) =>
    constraints(t).flatMap((c) =>
      c.kind === "ForeignKey" ? [{ from: t.name, ...c }] : [],
    ),
  );
  // InnoDB needs an ascending index whose leading columns cover the foreign key.
  const implicitIndexes =
    target.dialect === "mysql"
      ? relationships.flatMap((fk) => {
          const table = requireTable(fk.from);
          const covers = (names: string[]) =>
            fk.columns.every((name, i) => names[i] === name);
          if (
            constraints(table).some(
              (c) =>
                (c.kind === "PrimaryKey" ||
                  c.kind === "Unique" ||
                  c.kind === "Index") &&
                covers(
                  c.parts?.map((p) =>
                    "prefix" in p && p.prefix ? "" : (p.name ?? ""),
                  ) ?? c.columns,
                ),
            )
          )
            return [];
          if (
            [...byTable.get(fk.from)!.values()].some((i) =>
              covers(
                i.columns.map((c) =>
                  c.order?.toUpperCase() === "DESC" || i.fulltext
                    ? ""
                    : (c.name ?? ""),
                ),
              ),
            )
          )
            return [];
          return [
            {
              table: fk.from,
              name: fk.name ?? fk.columns[0],
              columns: fk.columns,
            },
          ];
        })
      : [];
  return {
    dependencyGraph: buildDependencies(
      result,
      [...indexes, ...inline],
      implicitIndexes,
      views.values(),
      !pg,
    ),
    namespaces: [...namespaces],
    sessionChanges,
    extensions: [...extensions],
    domains: [...domains.values()],
    views: [...views.values()],
    sequences: [...sequences.values()],
    tables: result,
    indexes: [...indexes, ...inline],
    implicitIndexes,
    relationships,
    types: [...types.values()],
    getTable,
  };
}
