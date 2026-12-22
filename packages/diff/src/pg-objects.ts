import { MigrationReviewError } from "./review-error.js";
import { getPrepared, registerPrepared } from "./prepared.js";
import { extractInheritance, inheritedTables } from "./pg-inherits.js";
import { dropOverlap } from "./pg-exclude.js";
import { reorderNullColumns } from "./pg-reorder.js";
import { revokePrivilege, tablePrivileges } from "./pg-privileges.js";
import { emptyRebuild } from "./pg-rebuild.js";
import {
  buildSchema,
  tokenize,
  parse,
  type Token,
  type Schema,
  type SchemaObject,
  type Target,
} from "sql-ddl-kit";
import type { SchemaInput } from "./analysis.js";
import { planDeployment, type DeploymentOptions } from "./deployment.js";
import { readSnapshot } from "./introspect.js";
import type { RiskAssessment, RiskLevel } from "./risk/types.js";

type ObjectType =
  | "exclusionConstraint"
  | "privilege"
  | "unlogged"
  | "collation"
  | "view"
  | "function"
  | "procedure"
  | "trigger"
  | "policy"
  | "materializedView"
  | "replicaIdentity"
  | "rowSecurity"
  | "forceRowSecurity"
  | "index";
interface Identity {
  object: ObjectType;
  name: string[];
  table: string[];
  argumentTypes?: string[];
  privilege?: string;
}
export type PgObjectChange = Identity &
  RiskAssessment & { kind: "add" | "drop" | "alter" };
interface Definition {
  identity: Identity;
  create: string;
  signature: string;
  drop: string;
  replace?: string;
}
const key = (path: string[]) => JSON.stringify(path);
const quote = (path: string[]) =>
  path.map((s) => '"' + s.replaceAll('"', '""') + '"').join(".");
function unsupported(): never {
  throw new MigrationReviewError("Unsupported PostgreSQL object definition");
}

const types = new Map(
  Object.entries({
    int: "integer",
    int4: "integer",
    integer: "integer",
    int2: "smallint",
    smallint: "smallint",
    int8: "bigint",
    bigint: "bigint",
    bool: "boolean",
    boolean: "boolean",
    varchar: "varchar",
    text: "text",
    uuid: "uuid",
    date: "date",
    json: "json",
    jsonb: "jsonb",
    numeric: "numeric",
    bytea: "bytea",
    "double precision": "double precision",
  }),
);

// Extract only declarative definitions. Semicolons inside dollar-quoted bodies,
// strings, comments and identifiers cannot terminate statements here.
function extract(sql: string, target: Target, extendedViews: boolean) {
  const definitions = new Map<string, Definition>();
  const views = new Set<string>();
  const replicas = new Map<string, string[]>();
  const base: string[] = [];
  const tokens = tokenize(sql, target);
  let start = 0;
  for (let i = 0; i <= tokens.length; i++) {
    if (i < tokens.length && tokens[i].text !== ";") continue;
    const t = tokens.slice(start, i);
    start = i + 1;
    if (!t.length) continue;
    const statement = sql.slice(t[0].start.offset, t.at(-1)!.end.offset) + ";";
    const words = t.map((x) => (x.kind === "word" ? x.text.toUpperCase() : ""));
    let cursor = 1;
    function identifier() {
      const token: Token | undefined = t[cursor++];
      if (token?.kind === "word") return token.text.toLowerCase();
      if (token?.kind === "identifier")
        return token.text.slice(1, -1).replaceAll('""', '"');
      return unsupported();
    }
    function path() {
      const parts = [identifier()];
      if (t[cursor]?.text === ".") {
        cursor++;
        parts.push(identifier());
      }
      return parts;
    }
    function record(identity: Identity, drop: string, replace?: string) {
      const id = JSON.stringify(identity);
      if (
        definitions.has(id) &&
        !["rowSecurity", "forceRowSecurity"].includes(identity.object)
      )
        unsupported();
      // Ignore comments and layout, preserving string literals, operator case
      // and quoted names. Opaque function bodies stay byte-for-byte intact.
      const signature = JSON.stringify(
        t.map((x) => (x.kind === "word" ? x.text.toLowerCase() : x.text)),
      );
      definitions.set(id, {
        identity,
        create: statement,
        signature,
        drop,
        replace,
      });
    }
    if (
      words[0] === "ALTER" &&
      words[1] === "TABLE" &&
      words[t[3]?.text === "." ? 5 : 3] === "REPLICA"
    ) {
      cursor = 2;
      const table = path();
      const mode = words[cursor + 2];
      if (
        words[cursor + 1] !== "IDENTITY" ||
        !["DEFAULT", "FULL", "NOTHING"].includes(mode) ||
        words.length !== cursor + 3
      )
        unsupported();
      const identity: Identity = {
        object: "replicaIdentity",
        table,
        name: table,
      };
      const id = JSON.stringify(identity);
      replicas.set(id, table);
      const prefix = "ALTER TABLE " + quote(table) + " REPLICA IDENTITY ";
      // The last ALTER wins. DEFAULT matches the implicit initial state.
      if (mode === "DEFAULT") definitions.delete(id);
      else
        definitions.set(id, {
          identity,
          create: prefix + mode + ";",
          drop: prefix + "DEFAULT;",
          signature: mode,
        });
      continue;
    }
    if (
      words[0] === "ALTER" &&
      words[1] === "TABLE" &&
      words.slice(-3).join(" ") === "ROW LEVEL SECURITY"
    ) {
      cursor = 2;
      const table = path();
      const op = words.slice(cursor, -3).join(" ");
      if (op !== "ENABLE" && op !== "FORCE") unsupported();
      record(
        {
          object: op === "ENABLE" ? "rowSecurity" : "forceRowSecurity",
          table,
          name: table,
        },
        "ALTER TABLE " +
          quote(table) +
          (op === "ENABLE" ? " DISABLE" : " NO FORCE") +
          " ROW LEVEL SECURITY;",
      );
      continue;
    }
    if (words[0] === "GRANT") {
      const permissions: string[] = [];
      while (true) {
        const p = words[cursor++];
        if (!tablePrivileges.has(p)) unsupported();
        permissions.push(p);
        if (t[cursor]?.text !== ",") break;
        cursor++;
      }
      if (words[cursor++] !== "ON") unsupported();
      if (words[cursor] === "TABLE") cursor++;
      const table = path();
      if (
        words[cursor++] !== "TO" ||
        [
          "PUBLIC",
          "CURRENT_USER",
          "SESSION_USER",
          "CURRENT_ROLE",
          "GROUP",
        ].includes(words[cursor])
      )
        unsupported();
      const name = [identifier()];
      if (cursor !== t.length || name[0].toLowerCase() === "public")
        unsupported();
      for (const privilege of permissions) {
        const identity: Identity = {
          object: "privilege",
          table,
          name,
          privilege,
        };
        definitions.set(JSON.stringify(identity), {
          identity,
          create:
            "GRANT " +
            privilege +
            " ON TABLE " +
            quote(table) +
            " TO " +
            quote(name) +
            ";",
          signature: privilege,
          drop: revokePrivilege(quote(table), name[0], privilege, quote(name)),
        });
      }
      continue;
    }
    if (
      words[0] === "CREATE" &&
      words[1] === "UNLOGGED" &&
      words[2] === "TABLE"
    ) {
      cursor = 3;
      const table = path();
      if (t[cursor]?.text !== "(") unsupported();
      base.push(
        "CREATE " + statement.slice(t[2].start.offset - t[0].start.offset),
      );
      const identity: Identity = { object: "unlogged", table, name: table };
      const prefix = "ALTER TABLE " + quote(table) + " SET ";
      definitions.set(JSON.stringify(identity), {
        identity,
        create: prefix + "UNLOGGED;",
        drop: prefix + "LOGGED;",
        signature: "UNLOGGED",
      });
      continue;
    }
    if (
      words[0] === "CREATE" &&
      words[1] === "TABLE" &&
      words.some((word, i) => word === "EXCLUDE" && words[i + 1] === "USING")
    ) {
      cursor = 2;
      const table = path();
      const pos = words.findIndex(
        (word, i) => word === "EXCLUDE" && words[i + 1] === "USING",
      );
      if (
        t[cursor].text !== "(" ||
        t[pos - 1].text !== "," ||
        words[pos + 2] !== "GIST" ||
        t[pos + 3]?.text !== "("
      )
        unsupported();
      cursor = pos + 4;
      const name = [identifier()];
      if (
        words[cursor] !== "WITH" ||
        JSON.stringify(t.slice(cursor + 1).map((t) => t.text)) !==
          JSON.stringify(["&", "&", ")", ")"])
      )
        unsupported();
      base.push(sql.slice(t[0].start.offset, t[pos - 1].start.offset) + ");");
      const identity: Identity = { object: "exclusionConstraint", table, name };
      const create =
        "ALTER TABLE " +
        quote(table) +
        " ADD EXCLUDE USING gist (" +
        quote(name) +
        " WITH &&);";
      definitions.set(JSON.stringify(identity), {
        identity,
        create,
        signature: create,
        drop: dropOverlap(quote(table), name[0]),
      });
      continue;
    }
    if (words[0] !== "CREATE") {
      base.push(statement);
      continue;
    }
    if (words[1] === "OR" && words[2] === "REPLACE") cursor = 3;
    const type = words[cursor++];
    if (type === "COLLATION") {
      const name = path();
      if (words[cursor] === "FROM") {
        cursor++;
        path();
        if (cursor !== t.length) unsupported();
      } else if (
        t[cursor]?.text !== "(" ||
        t.at(-1)?.text !== ")" ||
        !words.includes("PROVIDER")
      )
        unsupported();
      record(
        { object: "collation", name, table: [] },
        "DROP COLLATION " + quote(name) + " RESTRICT;",
      );
    } else if (type === "FUNCTION" || type === "PROCEDURE") {
      const name = path();
      const argumentTypes: string[] = [];
      if (t[cursor++]?.text !== "(") unsupported();
      while (t[cursor]?.text !== ")") {
        if (["OUT", "INOUT", "VARIADIC"].includes(words[cursor])) unsupported();
        if (words[cursor] === "IN") cursor++;
        // Optional argument name followed by a single built-in type.
        if (
          !["[", ",", ")"].includes(t[cursor + 1]?.text) &&
          words[cursor + 1] !== "PRECISION"
        )
          identifier();
        if (t[cursor]?.kind !== "word") unsupported();
        let arg = identifier();
        if (arg === "double" && words[cursor] === "PRECISION") {
          arg += " precision";
          cursor++;
        }
        let canonical = types.get(arg);
        if (!canonical) unsupported();
        if (t[cursor]?.text === "[" && t[cursor + 1]?.text === "]") {
          cursor += 2;
          canonical += "[]";
        }
        argumentTypes.push(canonical);
        if (t[cursor]?.text !== ",") break;
        cursor++;
        if (t[cursor]?.text === ")") unsupported();
      }
      if (
        t[cursor++]?.text !== ")" ||
        !words.includes("LANGUAGE") ||
        (!words.includes("RETURN") && !words.includes("AS"))
      )
        unsupported();
      const object = type === "FUNCTION" ? "function" : "procedure";
      record(
        { object, name, table: [], argumentTypes },
        "DROP " +
          type +
          " " +
          quote(name) +
          "(" +
          argumentTypes.join(", ") +
          ");",
        words[1] === "OR"
          ? statement
          : "CREATE OR REPLACE " +
              statement.slice(t[1].start.offset - t[0].start.offset),
      );
    } else if (
      type === "POLICY" ||
      type === "TRIGGER" ||
      (type === "CONSTRAINT" && words[2] === "TRIGGER")
    ) {
      if (type === "CONSTRAINT") cursor++;
      const name = [identifier()];
      const on = words.indexOf("ON", cursor);
      if (on < 0) unsupported();
      cursor = on + 1;
      const table = path();
      const object = type === "POLICY" ? "policy" : "trigger";
      if (object === "trigger" && !words.includes("EXECUTE")) unsupported();
      record(
        { object, name, table },
        "DROP " +
          object.toUpperCase() +
          " " +
          quote(name) +
          " ON " +
          quote(table) +
          ";",
      );
    } else if (type === "VIEW" && extendedViews) {
      const name = path();
      const as = words.indexOf("AS", cursor);
      if (as < 0 || !["SELECT", "WITH"].includes(words[as + 1])) unsupported();
      record(
        { object: "view", name, table: name },
        "DROP VIEW " + quote(name) + ";",
        words[1] === "OR"
          ? statement
          : "CREATE OR REPLACE " +
              statement.slice(t[1].start.offset - t[0].start.offset),
      );
    } else if (type === "MATERIALIZED" && words[cursor] === "VIEW") {
      cursor++;
      const name = path();
      if (words[3] === "IF" || !words.includes("AS")) unsupported();
      views.add(key(name));
      record(
        { object: "materializedView", name, table: name },
        "DROP MATERIALIZED VIEW " + quote(name) + ";",
      );
    } else if (views.size && (type === "INDEX" || type === "UNIQUE")) {
      const idx = parse(statement, target)[0];
      if (idx.kind !== "CreateIndex" || !views.has(key(idx.table))) {
        base.push(statement);
        continue;
      }
      if (idx.concurrently || idx.ifNotExists) unsupported();
      const name = [...idx.table.slice(0, -1), ...idx.name];
      record(
        { object: "index", name, table: idx.table },
        "DROP INDEX " + quote(name) + ";",
      );
    } else base.push(statement);
  }
  const ddl = base.join("\n");
  for (const { identity } of definitions.values()) {
    if (identity.object === "privilege" || identity.object === "unlogged")
      replicas.set(key(identity.table), identity.table);
  }
  const projected = /\binherits\b/i.test(ddl)
    ? extractInheritance(ddl, target)
    : { base: ddl, parents: new Map<string, string[]>() };
  const model = buildSchema(projected.base, target);
  if (replicas.size) {
    for (const table of replicas.values())
      if (!model.getTable(table)) unsupported();
  }
  return {
    ...projected,
    definitions,
    hasReplica: replicas.size > 0,
    schema: model,
  };
}

function assess(
  identity: Identity,
  kind: PgObjectChange["kind"],
): PgObjectChange {
  if (identity.object === "exclusionConstraint")
    return {
      ...identity,
      kind,
      level: kind === "drop" ? "critical" : "high",
      table_rewrite: false,
      table_locks: "reads_and_writes_blocked",
      reasons: [
        kind === "drop"
          ? "Removing the exclusion constraint allows overlaps."
          : "Validating the constraint blocks access and incompatible rows can reject the operation.",
      ],
    };
  if (identity.object === "privilege" || identity.object === "unlogged") {
    const rewrite = identity.object === "unlogged";
    return {
      ...identity,
      kind: rewrite ? "alter" : kind,
      level: "critical",
      table_rewrite: rewrite,
      table_locks: rewrite ? "reads_and_writes_blocked" : null,
      reasons: [
        rewrite
          ? "Changing persistence rewrites the table. Unlogged tables lose data after a crash and do not replicate."
          : "Review direct table access, default privileges and inherited membership. Owner privileges are preserved on removal.",
      ],
    };
  }
  if (identity.object === "replicaIdentity")
    return {
      ...identity,
      kind: "alter",
      level: "critical",
      table_rewrite: false,
      table_locks: "reads_and_writes_blocked",
      reasons: [
        "Review logical replication before changing row identity. FULL increases WAL volume and a missing key can prevent published updates and deletes.",
      ],
    };
  const security = ["policy", "rowSecurity", "forceRowSecurity"].includes(
    identity.object,
  );
  return {
    ...identity,
    kind,
    level:
      security ||
      kind === "drop" ||
      (["materializedView", "view"].includes(identity.object) &&
        kind === "alter")
        ? "critical"
        : "high",
    table_rewrite: null,
    table_locks: null,
    reasons: [
      security
        ? "Review row visibility and access changes before applying policies."
        : identity.object === "materializedView"
          ? "Materialized views store query results. Rebuilding one can lose its stored contents, grants or dependent objects."
          : identity.object === "view"
            ? "Review dependencies and access privileges. Dropping a view removes its grants and dependent rules."
            : "Review the trusted definition, dependencies and permissions before changing this object.",
    ],
  };
}

const extendedDDL =
  /\b(inherits|function|procedure|trigger|policy|exclude|grant|unlogged|materialized|security|view|replica|collation)\b/i;
function extendedView(sql: string, target: Target) {
  if (!/\bview\b/i.test(sql)) return false;
  let view = false,
    as = false;
  for (const t of tokenize(sql, target)) {
    if (t.text === ";") {
      view = false;
      as = false;
    }
    if (view && as && (t.text === ":" || t.kind === "number")) return true;
    if (t.kind !== "word") continue;
    const word = t.text.toUpperCase();
    if (word === "VIEW") view = true;
    if (!view) continue;
    if (
      word === "WITH" ||
      (as && ["AS", "GROUP", "UNION", "JOIN"].includes(word))
    )
      return true;
    if (word === "AS") as = true;
  }
  return false;
}

type Projection = ReturnType<typeof extract>;
type PreparedPg = {
  extended: boolean;
  normal: Projection;
  withViews: Projection | null;
};
const preparedObjects = new WeakMap<Schema, PreparedPg>();

/** Keep the normalized base model and the exact object definitions together.
 * A plain view can also participate in a comparison against an opaque view.
 * Prepare both interpretations up front, so neither comparison reparses it.
 */
export function preparePg(sql: string, target: Target) {
  if (!extendedDDL.test(sql)) return;
  const extended = extendedView(sql, target);
  const normal = extract(sql, target, extended);
  let withViews: Projection | null = normal;
  if (!extended && /\bview\b/i.test(sql)) {
    // DROP followed by re-creation is valid in a normal schema history.
    // Opaque view comparison only accepts final, declarative definitions.
    try {
      withViews = extract(sql, target, true);
    } catch {
      withViews = null;
    }
  }
  const schema = normal.parents.size ? { ...normal.schema } : normal.schema;
  preparedObjects.set(schema, { extended, normal, withViews });
  const objects: SchemaObject[] = Array.from(
    normal.definitions.values(),
    (d) => ({ ...d.identity, sql: d.create }),
  );
  for (const [child, name] of normal.parents) {
    const table: string[] = JSON.parse(child);
    objects.push({
      object: "inheritance",
      name,
      table,
      sql: "INHERITS (" + quote(name) + ")",
    });
  }
  return { schema, objects };
}

export function pgObjectDiff(
  source: SchemaInput,
  desired: SchemaInput,
  target: Target,
  options: DeploymentOptions,
) {
  const requested =
    options.reorderNullColumns?.length ||
    options.rebuildEmptyTables?.length ||
    options.recreateViews?.length;
  if (requested && (target.dialect !== "postgresql" || !options.transaction))
    throw Error("Explicit recreation requires a PostgreSQL transaction");
  if (target.dialect !== "postgresql") return;
  const ddl = (s: SchemaInput) =>
    typeof s === "string" ? s : readSnapshot(s, target);
  const a = ddl(source),
    b = ddl(desired);
  if (!requested && !extendedDDL.test(a) && !extendedDDL.test(b)) return;
  function prepared(sql: string) {
    const schema = getPrepared(sql, options);
    if (!schema) return;
    if (extendedDDL.test(sql)) return preparedObjects.get(schema);
    // If only the other side has extra objects, reuse the ordinary input
    // unchanged. Its SQL and schema are already an exact correspondence.
    const normal: Projection = {
      base: sql,
      parents: new Map(),
      definitions: new Map(),
      hasReplica: false,
      schema,
    };
    return { normal, withViews: normal, extended: false };
  }
  const leftModel = prepared(a),
    rightModel = prepared(b);
  const extendedViews =
    !!options.recreateViews?.length ||
    (leftModel?.extended ?? extendedView(a, target)) ||
    (rightModel?.extended ?? extendedView(b, target));
  function projection(sql: string, model: PreparedPg | undefined) {
    const data = model
      ? extendedViews
        ? model.withViews
        : model.normal
      : extract(sql, target, extendedViews);
    if (!data) unsupported();
    registerPrepared(data.base, data.schema, options);
    return data;
  }
  const left = projection(a, leftModel),
    right = projection(b, rightModel);
  const inheritance = inheritedTables(
    left,
    right,
    target,
    options.rebuildEmptyTables,
  );
  if (
    inheritance &&
    (options.renames?.length || options.reorderNullColumns?.length)
  )
    unsupported();
  if (
    !requested &&
    !inheritance &&
    !left.definitions.size &&
    !right.definitions.size &&
    !left.hasReplica &&
    !right.hasReplica
  )
    return;
  if (
    options.renames?.length &&
    (options.rebuildEmptyTables?.length ||
      options.renames.some((r) => r.object !== "table"))
  )
    unsupported();
  if (
    options.reorderNullColumns?.length &&
    (options.rebuildEmptyTables?.length || options.renames?.length)
  )
    unsupported();
  const rebuild = options.reorderNullColumns?.length
    ? reorderNullColumns(
        left.base,
        right.base,
        target,
        options.reorderNullColumns,
        options,
      )
    : options.rebuildEmptyTables?.length
      ? emptyRebuild(
          left.base,
          right.base,
          target,
          options.rebuildEmptyTables,
          options,
        )
      : undefined;
  const base = planDeployment(
    rebuild?.source ?? left.base,
    right.base,
    target,
    options,
    true,
  );
  if (inheritance) base.forwardSQL = inheritance.restore(base.forwardSQL);
  // Prefer CREATE OR REPLACE for option changes to retain grants and
  // dependent objects. A changing base may require removing a dependent
  // view before tables or columns can be dropped.
  const viewNames = new Set(options.recreateViews?.map(key));
  const selectedView = (d: Definition) =>
    ["view", "materializedView"].includes(d.identity.object) &&
    viewNames.has(key(d.identity.name));
  for (const name of viewNames)
    if (
      ![...left.definitions.values()].some(
        (d) => selectedView(d) && key(d.identity.name) === name,
      )
    )
      unsupported();
  const needsRecreation = (d: Definition) =>
    (selectedView(d) && !!base.forwardSQL) ||
    !!rebuild?.selected.has(quote(d.identity.table));
  const canReplace = (d: Definition) =>
    !selectedView(d) &&
    d.replace &&
    !(d.identity.object === "view" && base.forwardSQL);
  const before: string[] = [],
    after: string[] = [],
    late: string[] = [];
  const changes: PgObjectChange[] = [];
  const rebuilt = new Set<string>();
  for (const [id, d] of left.definitions) {
    if (
      d.identity.object === "materializedView" &&
      right.definitions.get(id)?.signature !== d.signature
    )
      rebuilt.add(key(d.identity.name));
  }
  const replacedViews = new Set(
    [...left.definitions]
      .filter(
        ([id, d]) =>
          d.identity.object === "view" &&
          (needsRecreation(d) ||
            (right.definitions.get(id)?.signature !== d.signature &&
              !canReplace(d))),
      )
      .map(([, d]) => key(d.identity.name)),
  );
  const differs = (d: Definition, other?: Definition) =>
    (d.identity.object === "trigger" &&
      replacedViews.has(key(d.identity.table))) ||
    needsRecreation(d) ||
    d.signature !== other?.signature ||
    (d.identity.object === "index" && rebuilt.has(key(d.identity.table)));
  for (const [id, d] of [...left.definitions].reverse()) {
    const next = right.definitions.get(id);
    if (!differs(d, next)) continue;
    if (!next) changes.push(assess(d.identity, "drop"));
    if (d.identity.object === "collation") {
      if (next) unsupported();
      late.push(d.drop);
      continue;
    }
    if (next && (canReplace(d) || d.identity.object === "replicaIdentity"))
      continue;
    // A replaced routine might still depend on a routine being removed.
    if (d.replace && d.identity.object !== "view" && !base.forwardSQL)
      late.push(d.drop);
    else before.push(d.drop);
  }
  for (const [id, d] of right.definitions) {
    const previous = left.definitions.get(id);
    if (!differs(d, previous)) continue;
    changes.push(assess(d.identity, previous ? "alter" : "add"));
    if (d.identity.object === "collation") before.push(d.create);
    else after.push(previous && canReplace(d) ? d.replace! : d.create);
  }
  if (rebuild) {
    base.changes.unshift(...rebuild.drops);
    base.summary.risk = "critical";
    base.rollbackSQL = null;
    base.rollbackReason =
      "A table rebuild cannot restore the original table identity or sequence state.";
  }
  const statements = [
    rebuild?.guard,
    ...before,
    rebuild?.drop,
    base.forwardSQL,
    ...after,
    ...late,
  ].filter(Boolean);
  const level: RiskLevel | null = changes.length
    ? base.summary.risk === "critical" ||
      changes.some((c) => c.level === "critical")
      ? "critical"
      : "high"
    : base.summary.risk;
  // Never expose a partially replaced policy or trigger to other sessions.
  const transaction =
    options.transaction ||
    changes.some((c) =>
      [
        "privilege",
        "unlogged",
        "exclusionConstraint",
        "policy",
        "trigger",
        "replicaIdentity",
        "rowSecurity",
        "forceRowSecurity",
        "materializedView",
        "view",
      ].includes(c.object),
    );
  const wrap = (sql: string) =>
    transaction && sql ? "BEGIN;\n" + sql + "\nCOMMIT;" : sql;
  return {
    identical: base.identical && changes.length === 0,
    // Withhold the entire plan if any base-table change requires review.
    sql: !base.identical && !base.forwardSQL ? "" : wrap(statements.join("\n")),
    risk: {
      level,
      changes: [
        ...base.changes.map(({ before, after, risk, ...identity }) => ({
          ...identity,
          ...risk,
        })),
        ...changes,
      ],
    },
    rollbackSQL:
      changes.length || base.rollbackSQL === null
        ? null
        : wrap(base.rollbackSQL),
    ...(changes.length
      ? {
          rollbackReason:
            "Stored object data, privileges and dependencies require a reviewed rollback.",
        }
      : base.rollbackReason
        ? { rollbackReason: base.rollbackReason }
        : {}),
  };
}
