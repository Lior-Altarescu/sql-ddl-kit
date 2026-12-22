import { MigrationReviewError } from "./review-error.js";
import {
  generate,
  parse,
  tokenize,
  type Schema,
  type Target,
  type Statement,
  type CreateDomain,
  type CreateView,
  type CreateSequence,
  type CreateExtension,
  type Namespace,
} from "sql-ddl-kit";
import { specialReference } from "./normalize.js";
import { snapshot } from "./structure.js";
import type { Change } from "./index.js";

const key = (x: unknown) => JSON.stringify(x);
function manual(detail: string): never {
  throw new MigrationReviewError(detail);
}

/** The caller plans these collections separately, retaining the original
 * table AST and session settings for structural comparison. */
export function comparisonBase(before: Schema, after: Schema): Schema {
  const { namespaces, extensions, types, sequences, domains, views } = after;
  return {
    ...before,
    namespaces,
    extensions,
    types,
    sequences,
    domains,
    views,
  };
}

// buildSchema retains only names for these families. Recover the declaration
// from the history, including extension versions and installation schemas.
function declarations(sql: string, target: Target) {
  const spaces = new Map<string, Namespace>();
  const extensions = new Map<string, CreateExtension>();
  for (const s of parse(sql, target)) {
    if (s.kind === "CreateExtension") {
      if (!extensions.has(s.name)) extensions.set(s.name, s);
    } else if (s.kind === "AlterExtension") {
      const prior = extensions.get(s.name);
      if (!prior) manual("Missing explicit extension declaration");
      extensions.set(s.name, { ...prior, version: s.version });
    } else if (s.kind === "DropExtension") extensions.delete(s.name);
    else if (s.kind === "CreateSchema" || s.kind === "CreateDatabase")
      spaces.set(s.name, s);
    else if (s.kind === "DropSchema" || s.kind === "DropDatabase")
      spaces.delete(s.name);
  }
  return { spaces, extensions };
}

type Definition = { name: string[] };
// Sequence syntax allows optional BY/WITH and reordered clauses. Preserve
// quoted ownership paths and reject conflicting settings before rendering.
function sequenceShape(s: CreateSequence, target: Target) {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const raw of s.options) {
    const words = tokenize(raw, target).map((t) =>
      t.kind === "word" ? t.text.toUpperCase() : t.text,
    );
    const kind = words[0] === "NO" ? words[1] : words[0];
    if (seen.has(kind)) manual("Duplicate sequence option " + kind);
    seen.add(kind);
    const option = words.join(" ");
    if (option === "OWNED BY NONE") continue;
    options.push(
      option
        .replace(/^(START WITH|INCREMENT BY) /, (m) => m.split(" ")[0] + " ")
        .replace(
          / ([+-] )?0*(\d+)$/,
          (_, sign, value) => " " + (sign === "- " ? "-" : "") + value,
        ),
    );
  }
  return options.sort();
}
function owned(s: CreateSequence, target: Target) {
  return sequenceShape(s, target).some((t) => t.startsWith("OWNED "));
}
function compareObjects<T extends Definition>(
  old: T[],
  desired: T[],
  shape: (v: T) => unknown = (v) =>
    snapshot("replace" in v ? { ...v, replace: false } : v),
) {
  const previous = new Map(old.map((s) => [key(s.name), s]));
  const added: T[] = [],
    changed = new Map<string, T>();
  for (const s of desired) {
    const id = key(s.name),
      prior = previous.get(id);
    if (!prior) added.push(s);
    else {
      if (key(shape(prior)) !== key(shape(s))) {
        changed.set(id, prior);
        added.push(s);
      }
      previous.delete(id);
    }
  }
  return { write: added, changed, removed: [...previous.values()] };
}

function typePath(name: string, target: Target) {
  return tokenize(name, target)
    .filter((t) => t.text !== ".")
    .map((t) =>
      t.kind === "identifier"
        ? t.text.slice(1, -1).replaceAll('""', '"')
        : t.text.toLowerCase(),
    );
}

// A bare type name can resolve through search_path. Treat a matching suffix
// as a possible dependency even if the model cannot establish the namespace.
function referencedBy(schema: Schema, id: string[], target: Target) {
  const references = (name: string) => {
    const path = typePath(name, target);
    return (
      path.at(-1) === id.at(-1) &&
      (path.length === 1 || id.length === 1 || key(path) === key(id))
    );
  };
  // Casts in defaults, checks, index expressions and view predicates carry
  // dependencies too. Traverse only AST collections, never the live model.
  const pending: unknown[] = [
    schema.tables,
    schema.domains,
    schema.indexes,
    schema.views,
  ];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    if (
      "kind" in node &&
      node.kind === "DataType" &&
      references((node as { kind: "DataType"; name: string }).name)
    )
      return true;
    for (const child of Object.values(node)) pending.push(child);
  }
  return false;
}

// Domains and simple SELECT views each have one upstream object. Visit
// chains iteratively so deeply nested definitions don't consume JS stack.
function ordered<T extends CreateDomain | CreateView>(
  items: T[],
  dependency: (s: T) => string[],
) {
  const pending = new Map(items.map((s) => [key(s.name), s]));
  const result: T[] = [];
  for (const obj of items) {
    const chain: T[] = [];
    const path = new Set<string>();
    let id = key(obj.name);
    while (pending.has(id)) {
      if (path.has(id)) manual("Cyclic object dependencies");
      path.add(id);
      const next = pending.get(id)!;
      chain.push(next);
      id = key(dependency(next));
    }
    for (const item of chain.reverse()) {
      pending.delete(key(item.name));
      result.push(item);
    }
  }
  return result;
}

// A view's output columns become the source of downstream views. Track
// explicit projections and WHERE inputs separately. Adding a column behind
// SELECT * is different: both servers fix its expansion at creation time.
function viewSources(
  schema: Schema,
  views: CreateView[],
  target: Target,
  prior?: Map<string, Map<string, string>>,
  retained?: Map<string, CreateView>,
) {
  const fold = (name: string) =>
    target.dialect === "mysql" ? name.toLowerCase() : name;
  const sources = new Map<string, Map<string, string>>();
  for (const t of schema.tables) {
    sources.set(
      key(t.name),
      new Map(t.columns.map((c) => [fold(c.name), key(snapshot(c.dataType))])),
    );
  }
  for (const v of views) {
    const source = sources.get(key(v.from));
    if (!source) manual("Unresolved view source " + key(v.from));
    const id = key(v.name);
    if (sources.has(id)) manual("Duplicate table and view name");
    const previous = retained?.get(id);
    const refs = (view: CreateView, input: Map<string, string>) => {
      const names = view.columns.slice();
      JSON.stringify(view.where, (_, node) => {
        if (
          node?.kind === "Reference" &&
          (node.quoted ||
            input.has(fold(node.name.at(-1))) ||
            !specialReference(String(node.name)))
        )
          names.push(node.name);
        return node;
      });
      return names.map((path) => {
        const qualifier = path.slice(0, -1);
        if (
          qualifier.length &&
          key(qualifier) !== key(view.from.slice(-qualifier.length))
        )
          manual("Unresolved view qualifier");
        return fold(path.at(-1)!);
      });
    };
    if (previous) {
      const old = prior!.get(key(previous.from))!;
      // A replaced predicate still exists while base-table DDL runs.
      if (
        previous.columns.length
          ? refs(previous, old).some(
              (name) => old.get(name) !== source.get(name),
            )
          : key([...old]) !== key([...source])
      )
        manual("Changing the source columns of a retained view");
    }
    const names = refs(v, source);
    if (names.some((name) => !source.has(name)))
      manual("Unresolved view column");
    const output = names.slice(0, v.columns.length);
    if (new Set(output).size !== output.length)
      manual("Duplicate view output column");
    sources.set(
      id,
      output.length ? new Map(output.map((n) => [n, source.get(n)!])) : source,
    );
  }
  return sources;
}

// A literal default bound to a different sequence is independent. Keep
// dynamic calls and unrecognized expressions conservative.
function possiblyReferenced(schema: Schema, sequence: string[]) {
  const tables = schema.tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => ({
      ...c,
      constraints: c.constraints.filter((k) => {
        if (k.kind !== "Default") return true;
        const literal = /^nextval\('([a-z_][a-z0-9_]*)'::regclass\)$/i
          .exec(k.expression)?.[1]
          ?.toLowerCase();
        return (
          !literal ||
          literal === sequence.at(-1) ||
          !schema.sequences.some((s) => s.name.at(-1) === literal)
        );
      }),
    })),
  }));
  return /\b(nextval|currval|setval|regclass)\b/i.test(
    key([tables, schema.domains, schema.views]),
  );
}

export function planObjects(
  before: Schema,
  after: Schema,
  target: Target,
  beforeSql: string,
  afterSql: string,
) {
  const beforeTables: Change[] = [],
    afterTables: Change[] = [],
    prefix: Statement[] = [],
    suffix: Statement[] = [],
    cleanup: Statement[] = [];
  const append = (
    object: Change["object"],
    s: Statement & { name: string | string[] },
    prior?: Definition,
  ) => {
    const name = typeof s.name === "string" ? [s.name] : s.name;
    (object === "view" ? afterTables : beforeTables).push({
      kind: prior ? "alter" : "add",
      ...(prior && { before: snapshot(prior) }),
      object,
      name: [...name],
      table: [...name],
      after: snapshot(s),
    });
    (object === "view" ? suffix : prefix).push(s);
  };
  if (
    before.namespaces.length ||
    after.namespaces.length ||
    before.extensions.length ||
    after.extensions.length
  ) {
    const old = declarations(beforeSql, target),
      desired = declarations(afterSql, target);
    for (const kind of ["namespaces", "extensions"] as const) {
      const previous = new Set(before[kind]);
      for (const name of after[kind]) {
        const exists = previous.delete(name);
        if (kind === "namespaces") {
          const declaration = desired.spaces.get(name)!;
          if (exists) {
            if (old.spaces.get(name)!.kind !== declaration.kind)
              manual("Namespace kind change");
            continue;
          }
          if (
            target.dialect === "postgresql" &&
            declaration.kind === "CreateDatabase"
          )
            manual("PostgreSQL CREATE DATABASE in a schema migration");
          append("namespace", declaration);
        } else {
          const declaration = desired.extensions.get(name);
          if (exists) {
            const prior = old.extensions.get(name);
            if (
              prior &&
              declaration &&
              key(snapshot(prior)) !== key(snapshot(declaration))
            ) {
              if (
                prior.ifNotExists ||
                declaration.ifNotExists ||
                prior.cascade ||
                declaration.cascade ||
                prior.schema !== declaration.schema
              )
                manual("Changing extension options");
              beforeTables.push({
                kind: "alter",
                object: "extension",
                name: [name],
                table: [name],
                before: snapshot(prior),
                after: snapshot(declaration),
              });
              prefix.push({
                kind: "AlterExtension",
                name,
                version: declaration.version,
                start: declaration.start,
                end: declaration.end,
              });
            }
            continue;
          }
          if (!declaration) manual("Missing explicit extension declaration");
          append("extension", declaration);
        }
      }
      for (const name of previous) {
        if (kind === "extensions") {
          const prior = old.extensions.get(name);
          if (
            !prior ||
            prior.ifNotExists ||
            prior.cascade ||
            target.dialect !== "postgresql" ||
            target.extensions?.includes(name)
          )
            manual("Dropping extensions without explicit ownership");
          // RESTRICT preserves dependencies outside this input. Remove the
          // extension after its consumers, before its installation schema.
          afterTables.push({
            kind: "drop",
            object: "extension",
            name: [name],
            table: [name],
            before: snapshot(prior),
          });
          suffix.push({
            kind: "DropExtension",
            name,
            ifExists: false,
            behavior: "RESTRICT",
            start: prior.start,
            end: prior.end,
          });
          continue;
        }
        const schema = old.spaces.get(name);
        if (target.dialect !== "postgresql" || schema?.kind !== "CreateSchema")
          manual("Dropping " + kind);
        afterTables.push({
          kind: "drop",
          object: "namespace",
          name: [name],
          table: [name],
          before: snapshot(schema),
        });
        cleanup.push({
          ...schema,
          kind: "DropSchema",
          conditional: false,
          behavior: "RESTRICT",
        });
      }
    }
  }
  const enums = compareObjects(before.types, after.types);
  const sequences = compareObjects(before.sequences, after.sequences, (s) =>
    sequenceShape(s, target),
  );
  const domains = compareObjects(before.domains, after.domains);
  const views = compareObjects(before.views, after.views);
  const base = (s: CreateDomain) =>
    s.dataType.builtIn ? [] : typePath(s.dataType.name, target);
  type Removable = "view" | "sequence" | "domain" | "enum";
  function remove(
    object: Removable,
    s: Definition & { start: Statement["start"]; end: Statement["end"] },
    replacement = false,
    beforeCreate = false,
  ) {
    const { name, start, end } = s;
    const early = object === "view" || replacement || beforeCreate;
    if (!replacement)
      (early ? beforeTables : afterTables).push({
        kind: "drop",
        object,
        name: [...name],
        table: [...name],
        before: snapshot(s),
      });
    const common = { name, start, end, ifExists: false };
    const kinds = {
      domain: "DropDomain",
      view: "DropView",
      sequence: "DropSequence",
      enum: "DropType",
    } as const;
    (early ? prefix : suffix).push({ ...common, kind: kinds[object] });
  }

  // Dropping views outside-in avoids invalidating a retained dependant.
  const viewOrder = ordered(after.views, (v) => v.from);
  for (const v of views.write) {
    const prior = views.changed.get(key(v.name));
    if (
      prior &&
      (!prior.columns.length ||
        key(prior.columns) !== key(v.columns.slice(0, prior.columns.length)) ||
        key(prior.from) !== key(v.from))
    )
      manual("Altering view shape or source");
  }
  if (viewOrder.length) {
    const old = viewSources(
      before,
      ordered(before.views, (v) => v.from),
      target,
    );
    viewSources(
      after,
      viewOrder,
      target,
      old,
      new Map(before.views.map((v) => [key(v.name), v])),
    );
  }
  for (const v of ordered(views.removed, (v) => v.from).reverse())
    remove("view", v);
  for (const d of domains.changed.values()) {
    if (referencedBy(before, d.name, target))
      manual("Replacing a referenced domain");
    remove("domain", d, true);
  }
  for (const s of enums.write) {
    const prior = enums.changed.get(key(s.name));
    if (prior) {
      const original = new Set(prior.values);
      if (new Set(s.values).size !== s.values.length)
        manual("Duplicate enum label");
      if (key(s.values.filter((v) => original.has(v))) === key(prior.values)) {
        // Insert each new value before the next existing label, preserving
        // both enum sort order and the identity of the existing type.
        let at = 0;
        for (const value of s.values) {
          if (value === prior.values[at]) at++;
          else
            prefix.push({
              kind: "AddEnumValue",
              name: s.name,
              value,
              before: prior.values[at],
              start: s.start,
              end: s.end,
            });
        }
        beforeTables.push({
          kind: "alter",
          object: "enum",
          name: s.name,
          table: s.name,
          before: snapshot(prior),
          after: snapshot(s),
        });
        continue;
      }
      if (referencedBy(before, prior.name, target))
        manual("Replacing a referenced enum");
      remove("enum", prior, true);
    }
    append("enum", s, prior);
  }
  for (const s of sequences.write) {
    sequenceShape(s, target);
    const prior = sequences.changed.get(key(s.name));
    const ownership = s.options.find((o) => /^OWNED\b/i.test(o));
    const options = s.options.filter((o) => o !== ownership);
    const alter = (options: string[]): Statement => ({
      kind: "AlterSequence",
      name: s.name,
      start: s.start,
      end: s.end,
      options,
    });
    if (prior) {
      // Detach ownership before the old column can be dropped. START does
      // not rewind the live counter. Never use RESTART or recreate a sequence.
      if (owned(prior, target)) options.push("OWNED BY NONE");
      if (options.length) prefix.push(alter(options));
      beforeTables.push({
        kind: "alter",
        object: "sequence",
        name: s.name,
        table: s.name,
        before: snapshot(prior),
        after: snapshot(s),
      });
    } else append("sequence", { ...s, options });
    if (ownership && owned(s, target)) {
      const path = tokenize(ownership, target)
        .slice(2)
        .filter((t) => t.text !== ".")
        .map((t) =>
          t.kind === "identifier"
            ? t.text.slice(1, -1).replaceAll('""', '"')
            : t.text.toLowerCase(),
        );
      const col = path.pop();
      if (!after.getTable(path)?.columns.some((c) => c.name === col))
        manual("Sequence ownership");
      suffix.push(alter([ownership]));
    }
  }
  for (const d of ordered(domains.write, base))
    append("domain", d, domains.changed.get(key(d.name)));

  // Once tables have been changed, remove their old types in reverse order.
  for (const d of ordered(domains.removed, base).reverse()) {
    if (referencedBy(after, d.name, target))
      manual("Dropping a referenced domain");
    remove("domain", d);
  }
  for (const e of enums.removed) {
    if (referencedBy(after, e.name, target))
      manual("Dropping a referenced enum");
    remove("enum", e);
  }
  for (const s of sequences.removed) {
    // SERIAL chooses the next available sequence name at CREATE time.
    // Release a conflicting name first only if no surviving source uses it.
    const conflict = after.tables.some(
      (t) =>
        !before.getTable(t.name) &&
        (t.name.at(-2) ?? "public") === (s.name.at(-2) ?? "public") &&
        t.columns.some(
          (c) =>
            c.dataType.builtIn &&
            /^(smallserial|serial|bigserial)$/i.test(c.dataType.name) &&
            t.name.at(-1) + "_" + c.name + "_seq" === s.name.at(-1),
        ),
    );
    if (
      owned(s, target) ||
      possiblyReferenced(after, s.name) ||
      (conflict && possiblyReferenced(before, s.name))
    )
      manual("Dropping an owned or possibly referenced sequence");
    remove("sequence", s, false, conflict);
  }
  const writing = new Set(views.write);
  for (const s of viewOrder) {
    if (!writing.has(s)) continue;
    const prior = views.changed.get(key(s.name));
    if (prior) {
      append("view", { ...s, replace: true }, prior);
    } else {
      if (s.replace) manual("CREATE OR REPLACE VIEW");
      append("view", s);
    }
  }
  return {
    changes: [...beforeTables, ...afterTables],
    beforeTables,
    afterTables,
    prefix: generate(prefix, target),
    suffix: generate([...suffix, ...cleanup], target),
  };
}
