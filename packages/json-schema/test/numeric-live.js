// Compare the JSON wire value with the same value after the server's SQL cast.
// Cases requiring intentional rounding belong in serialization-policy tests.
export function numericCases({ target, pg, run, validate, compare, literal }) {
  const ddl = `CREATE TABLE numeric_boundaries (
    single_val FLOAT(24), wide_val FLOAT(25), native_real REAL,
    signed_val BIGINT, fixed_val DECIMAL(5,2),
    ${
      pg
        ? "unbounded NUMERIC, tiny NUMERIC(2,4), coarse NUMERIC(3,-2)"
        : "unsigned_val BIGINT UNSIGNED, zero_precision DECIMAL(0,0), fixed_float FLOAT(5,2), huge_float FLOAT(50,1), huge_double DOUBLE(50,1)"
    }
  )`;
  run(ddl);
  const empty = Object.fromEntries(
    (pg
      ? "single_val wide_val native_real signed_val fixed_val unbounded tiny coarse"
      : "single_val wide_val native_real signed_val fixed_val unsigned_val zero_precision fixed_float huge_float huge_double"
    )
      .split(" ")
      .map((k) => [k, null]),
  );
  const exact = validate(ddl, "numeric_boundaries");
  const approximate = validate(ddl, "numeric_boundaries", {
    ...target,
    serialization: { bigint: "integer", decimal: "number" },
  });
  function probe(column, value, expected, check = exact, sql = literal(value)) {
    compare(
      check,
      { ...empty, [column]: value },
      `INSERT INTO numeric_boundaries(${column}) VALUES (${sql})`,
      expected,
    );
  }
  for (const sign of [-1, 1]) {
    probe("single_val", sign * 3.4028234663852886e38, true);
    probe("single_val", sign * 3.4028235e38, pg);
    probe("single_val", sign * 1e39, false);
    probe("single_val", sign * 1e-46, !pg);
    probe("wide_val", sign * 1e39, true);
    probe("native_real", sign * 1e39, !pg);
    probe("fixed_val", sign * 999.99, true, approximate);
    probe("fixed_val", sign * 1000, false, approximate);
    probe("signed_val", sign * 1e20, false, approximate);
  }
  probe("signed_val", "-9223372036854775808", true);
  probe("signed_val", "-9223372036854775809", false);
  if (pg) {
    probe("tiny", "0.0099", true);
    probe("tiny", "0.01", false);
    probe("coarse", "99900", true);
    probe("coarse", "100000", false);
    for (const edge of [0, 1]) {
      const whole = 131072 + edge,
        fraction = 16383 + edge;
      probe(
        "unbounded",
        "9".repeat(whole),
        !edge,
        exact,
        `repeat('9',${whole})::numeric`,
      );
      probe(
        "unbounded",
        "0." + "9".repeat(fraction),
        !edge,
        exact,
        `('0.'||repeat('9',${fraction}))::numeric`,
      );
    }
  } else {
    probe("zero_precision", "9999999999", true);
    probe("zero_precision", "10000000000", false);
    probe("unsigned_val", "18446744073709551615", true);
    probe("unsigned_val", "18446744073709551616", false);
    probe("unsigned_val", 2 ** 64, false, approximate);
    probe("fixed_float", 999.99, true);
    probe("fixed_float", 1000, false);
    probe("huge_float", 1e40, false);
    probe("huge_double", 1e40, true);
  }
}
