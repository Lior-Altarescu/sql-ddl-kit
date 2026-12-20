import {
  parse,
  tokenize,
  type Schema,
  type Column,
  type Span,
} from "sql-ddl-kit";

// PostgreSQL needs USING for these built-in scalar input conversions.
// Never include bounded character or bit strings here. An explicit cast
// can truncate them where the normal assignment would reject the row.
export function needsTextCast(before: Column, after: Column) {
  const a = before.dataType,
    b = after.dataType;
  return (
    a.builtIn &&
    b.builtIn &&
    !a.dimensions.length &&
    !b.dimensions.length &&
    /^(text|varchar|char|character varying|character)$/i.test(a.name) &&
    /^(smallint|int|integer|bigint|numeric|decimal|float|real|double precision|boolean|uuid|json|jsonb|date|time|timetz|timestamp|timestamptz|interval|inet|cidr|macaddr|macaddr8|xml)$/i.test(
      b.name,
    )
  );
}

export function textInputCast(
  a: Column,
  b: Column,
  column: Column,
  span: Span,
) {
  if (!needsTextCast(a, b)) return {};
  const ref = {
    ...span,
    kind: "Reference" as const,
    name: [column.name],
    quoted: true,
  };
  // A direct bpchar input conversion includes CHAR padding. Going through
  // text strips the padding before e.g. uuid_in validates the value.
  const operand = /^(char|character)$/i.test(a.dataType.name)
    ? {
        ...span,
        kind: "Cast" as const,
        operand: ref,
        dataType: {
          ...span,
          kind: "DataType" as const,
          name: "text",
          builtIn: true,
          arguments: [],
          modifiers: [],
          dimensions: [],
        },
      }
    : ref;
  return {
    using: {
      ...span,
      kind: "Cast" as const,
      operand,
      dataType: column.dataType,
    },
  };
}

// A numeric column alone cannot establish time units. Use UTC regardless of
// the server time zone, and qualify both functions to avoid name shadowing.
export function epochCast(
  a: Column,
  b: Column,
  name: string,
  unit?: "seconds" | "milliseconds",
) {
  if (
    !a.dataType.builtIn ||
    !b.dataType.builtIn ||
    a.dataType.name !== "bigint" ||
    b.dataType.name !== "timestamp" ||
    a.dataType.dimensions.length ||
    b.dataType.dimensions.length
  )
    return {};
  if (unit !== "seconds" && unit !== "milliseconds")
    throw new Error(
      "BIGINT to TIMESTAMP requires an explicit epochUnit or a manual conversion",
    );
  const input =
    'CAST("' +
    name.replaceAll('"', '""') +
    '" AS DOUBLE PRECISION)' +
    (unit === "milliseconds" ? " / 1000.0" : "");
  const [stmt] = parse(
    "ALTER TABLE t ALTER COLUMN c TYPE TIMESTAMP USING pg_catalog.timezone('UTC', pg_catalog.to_timestamp(" +
      input +
      "))",
    { dialect: "postgresql" },
  );
  const action = (stmt as Extract<typeof stmt, { kind: "AlterTable" }>)
    .actions[0];
  return {
    using: (action as Extract<typeof action, { kind: "AlterType" }>).using,
  };
}

// Two different enum types have no implicit assignment cast in PostgreSQL.
// Resolve both against explicit declarations before converting through text.
export function enumCast(
  a: Column,
  b: Column,
  name: string,
  before: Schema,
  after: Schema,
) {
  if (
    a.dataType.builtIn ||
    b.dataType.builtIn ||
    a.dataType.dimensions.length ||
    b.dataType.dimensions.length
  )
    return {};
  const target = { dialect: "postgresql" } as const;
  const resolve = (c: Column, s: Schema) => {
    const path = tokenize(c.dataType.name, target)
      .filter((t) => t.text !== ".")
      .map((t) =>
        t.kind === "identifier"
          ? t.text.slice(1, -1).replaceAll('""', '"')
          : t.text.toLowerCase(),
      );
    return s.types.some((t) => JSON.stringify(t.name) === JSON.stringify(path));
  };
  if (!resolve(a, before) || !resolve(b, after)) return {};
  const [stmt] = parse(
    'ALTER TABLE t ALTER COLUMN c TYPE TEXT USING CAST(CAST("' +
      name.replaceAll('"', '""') +
      '" AS TEXT) AS ' +
      b.dataType.name +
      ")",
    target,
  );
  const action = (stmt as Extract<typeof stmt, { kind: "AlterTable" }>)
    .actions[0];
  return {
    using: (action as Extract<typeof action, { kind: "AlterType" }>).using,
  };
}
