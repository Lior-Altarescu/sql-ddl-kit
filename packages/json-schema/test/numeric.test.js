import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { generateJsonSchema } from "../dist/index.js";
const mysql = { dialect: "mysql" },
  pg = { dialect: "postgresql" };
const numeric = { serialization: { bigint: "integer", decimal: "number" } };
const validators = [
  ["7", new Ajv({ strict: true })],
  ["2020-12", new Ajv2020({ strict: true })],
];
function exercise(target, type, valid, invalid, before = "") {
  for (const [draft, ajv] of validators) {
    const result = generateJsonSchema(
      before + "create table t(n " + type + " not null)",
      { ...target, draft },
    );
    const validate = ajv.compile(result.schemas.t);
    for (const [values, ok] of [
      [valid, true],
      [invalid, false],
    ])
      for (const n of values) {
        assert.equal(
          validate({ n }),
          ok,
          type + " value " + String(n).slice(0, 70),
        );
      }
  }
}
test("canonical exact numeric strings and PostgreSQL storage limits", () => {
  const malformed = [
    "",
    "1e10",
    "1.",
    ".1",
    "1\n",
    "1 0",
    "12\u0000",
    "１２",
    "+4",
    "0x10",
    "1_0",
    "NaN",
    "-Infinity",
    "0".repeat(100000),
    12,
    {},
    [],
  ];
  exercise(
    pg,
    "numeric",
    ["1".repeat(131072), "0." + "1".repeat(16383)],
    ["1".repeat(131073), "0." + "1".repeat(16384), ...malformed],
  );
  exercise(
    mysql,
    "decimal(0,0)",
    ["-9999999999", "0"],
    ["-10000000000", "1.2", ...malformed],
  );
  for (const target of [mysql, pg])
    exercise(
      target,
      "bigint",
      ["-9223372036854775808"],
      ["-9223372036854775809", "9".repeat(100000), ...malformed],
    );
});
test("numeric serialization options retain ranges and avoid nonfinite schema values", () => {
  const m = { ...mysql, ...numeric },
    p = { ...pg, ...numeric };
  exercise(
    p,
    "bigint",
    [0, Number.MAX_SAFE_INTEGER, -(2 ** 63)],
    [2 ** 63, -1e20, 1.2],
  );
  exercise(m, "bigint unsigned", [0, 2 ** 63], [-1, 2 ** 64]);
  exercise(p, "numeric(3,-2)", [-99900, 99900], [100000, -100000]);
  exercise(p, "numeric(2,4)", [-0.0099, 0, 0.0099], [0.01, -0.01]);
  exercise(p, "numeric(22,2)", [-1e19, 1e19], [1e20, -1e20]);
  exercise(m, "decimal(22,2) unsigned", [0, 1e19], [1e20, -1]);
  exercise(p, "numeric", [1e308], ["NaN"]);
  exercise(p, "numeric(1000,0)", [1e308], ["1"]);
  exercise(p, "numeric(1,1000)", [0], [Number.MIN_VALUE]);
  exercise(p, "numeric(20,1000)", [0], [Number.MIN_VALUE]);
});
test("binary32 versus binary64, MySQL REAL session modes and scaled FLOAT", () => {
  const edge = 3.4028234663852886e38;
  for (const t of ["FLOAT4", "REAL", "FLOAT(24)"]) {
    exercise(
      pg,
      t,
      [edge, -edge, 0, 3.4028235e38, 1e-45],
      [-1e39, 1e39, 1e-46, -1e-46],
    );
  }
  for (const t of ["FLOAT", "FLOAT(24)", "FLOAT4"])
    exercise(mysql, t, [edge, 0, 1e-46], [3.4028235e38, 1e39]);
  exercise(mysql, "float unsigned", [0, 1], [-1, 1e39]);
  exercise(mysql, "float(50,1)", [1e37], [1e40]);
  exercise(mysql, "double(50,1)", [1e40], [1e50]);
  exercise(mysql, "float(5,2)", [0, 999.99], [-1000, 1000]);
  exercise(mysql, "double unsigned", [1e39], [-1]);
  for (const t of ["FLOAT", "float(25)", "DOUBLE PRECISION"])
    exercise(pg, t, [1e39, 1e-46], ["1"]);
  exercise(mysql, "real", [1e39], ["1"]);
  exercise({ ...mysql, sqlMode: ["REAL_AS_FLOAT"] }, "real", [1], [1e39]);
  exercise(mysql, "real", [1], [1e39], "SET sql_mode='ANSI';");
  exercise(
    mysql,
    "real",
    [1e39],
    ["1"],
    "SET sql_mode='ANSI'; SET sql_mode='';",
  );
});
