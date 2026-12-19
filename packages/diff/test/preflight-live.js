import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { runPreflight } from "../dist/index.js";

const [id, dialect, version] = process.argv.slice(2);
const pg = dialect === "postgresql";
const target = { dialect, version };

function execute(input) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      id,
      ...(pg
        ? [
            "psql",
            "-XqA",
            "-P",
            "footer=off",
            "-U",
            "postgres",
            "-v",
            "ON_ERROR_STOP=1",
            "-v",
            "VERBOSITY=verbose",
          ]
        : [
            "mysql",
            "--batch",
            "--default-character-set=utf8mb4",
            "-uroot",
            "ddl_test",
          ]),
    ],
    { input, encoding: "utf8", stdio: "pipe" },
  ).trim();
}

// Only the test harness can change data. Run every probe in a read-only
// transaction and preserve counts as text, just as a driver can do for BIGINT.
async function query(sql) {
  const rows = execute("START TRANSACTION READ ONLY;\n" + sql).split("\n");
  assert.equal(rows.length, 2, sql);
  return [{ [rows[0]]: rows[1] }];
}

// The desired DDL and the independent ALTER below must agree on the seeded
// counterexample. An unrelated syntax error is not evidence of a correct block.
async function trial({
  before,
  after,
  seed,
  alter,
  error,
  repair,
  counts,
  setup = before + seed,
}) {
  execute(setup);
  const check = () => runPreflight(before, after, target, query);
  const report = await check();
  assert.equal(report.status, "blocked", JSON.stringify(report));
  const failures = report.checks.map((c) => c.count).filter((n) => n !== "0");
  assert.deepEqual(failures.sort(), counts, JSON.stringify(report));
  assert.throws(() => execute(alter), error);
  execute(repair);
  const clean = await check();
  assert.equal(clean.status, "pass", JSON.stringify(clean));
  assert.equal(clean.checks.length, report.checks.length);
  assert.ok(clean.checks.every((c) => c.count === "0"));
  execute(alter);
}

function changeType(name, type) {
  return (
    "ALTER TABLE " +
    name +
    (pg ? " ALTER COLUMN v TYPE " : " MODIFY COLUMN v ") +
    type +
    ";"
  );
}

await trial({
  before: "CREATE TABLE pf_text(v VARCHAR(32));",
  after: "CREATE TABLE pf_text(v VARCHAR(3));",
  seed: "INSERT INTO pf_text VALUES ('abc'),('🦊界é'),('abcd'),('🦊界éX'),(NULL);",
  alter: changeType("pf_text", "VARCHAR(3)"),
  error: pg ? /22001/ : /ERROR (1265|1406)/,
  repair: "UPDATE pf_text SET v=LEFT(v,3) WHERE CHAR_LENGTH(v)>3;",
  counts: ["2"],
});

await trial({
  before: "CREATE TABLE pf_required(v INT);",
  after: "CREATE TABLE pf_required(v INT NOT NULL);",
  seed: "INSERT INTO pf_required VALUES (NULL),(0),(NULL);",
  alter: pg
    ? "ALTER TABLE pf_required ALTER COLUMN v SET NOT NULL;"
    : "ALTER TABLE pf_required MODIFY v INT NOT NULL;",
  error: pg ? /23502/ : /ERROR (1138|1265)/,
  repair: "UPDATE pf_required SET v=1 WHERE v IS NULL;",
  counts: ["2"],
});

await trial({
  before: "CREATE TABLE pf_small(v INT);",
  after: "CREATE TABLE pf_small(v SMALLINT);",
  seed: "INSERT INTO pf_small VALUES (-32769),(-32768),(32767),(32768),(NULL);",
  alter: changeType("pf_small", "SMALLINT"),
  error: pg ? /22003/ : /ERROR 1264/,
  repair: "DELETE FROM pf_small WHERE v IN (-32769,32768);",
  counts: ["2"],
});

if (!pg)
  await trial({
    before: "CREATE TABLE pf_unsigned(v BIGINT);",
    after: "CREATE TABLE pf_unsigned(v BIGINT UNSIGNED);",
    seed: "INSERT INTO pf_unsigned VALUES (-1),(0),(9223372036854775807),(NULL);",
    alter: changeType("pf_unsigned", "BIGINT UNSIGNED"),
    error: /ERROR 1264/,
    repair: "DELETE FROM pf_unsigned WHERE v=-1;",
    counts: ["1"],
  });

await trial({
  before: "CREATE TABLE pf_money(v DECIMAL(10,3));",
  after: "CREATE TABLE pf_money(v DECIMAL(5,2));",
  seed: "INSERT INTO pf_money VALUES (1000),(-1000),(999.99),(-999.99),(0.001),(NULL);",
  alter: changeType("pf_money", "DECIMAL(5,2)"),
  error: pg ? /22003/ : /ERROR 1264/,
  repair: "DELETE FROM pf_money WHERE ABS(v)>=1000 OR v=0.001;",
  counts: ["1", "2"],
});

await trial({
  before: "CREATE TABLE pf_unique(tenant INT, code INT);",
  after:
    "CREATE TABLE pf_unique(tenant INT, code INT, CONSTRAINT uq_pair UNIQUE(tenant,code));",
  seed: "INSERT INTO pf_unique VALUES (1,10),(2,10),(1,10),(1,NULL),(1,NULL),(NULL,10),(NULL,10);",
  alter: "ALTER TABLE pf_unique ADD CONSTRAINT uq_pair UNIQUE(tenant,code);",
  error: pg ? /23505/ : /ERROR 1062/,
  repair:
    "DELETE FROM pf_unique WHERE tenant=1 AND code=10; INSERT INTO pf_unique VALUES (1,10);",
  counts: ["2"],
});

await trial({
  before: "CREATE TABLE pf_pk(a INT, b INT);",
  after: "CREATE TABLE pf_pk(a INT, b INT, PRIMARY KEY(a,b));",
  seed: "INSERT INTO pf_pk VALUES (1,1),(1,1),(NULL,2),(1,2);",
  alter: "ALTER TABLE pf_pk ADD PRIMARY KEY(a,b);",
  error: pg ? /23502|23505/ : /ERROR (1138|1265|1062)/,
  repair:
    "DELETE FROM pf_pk WHERE a IS NULL OR b=1; INSERT INTO pf_pk VALUES (1,1);",
  counts: ["1", "2"],
});

const codes = pg
  ? "CREATE TABLE pf_codes(code VARCHAR(20));"
  : "CREATE TABLE pf_codes(code VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci);";
const unique = "CREATE UNIQUE INDEX ux_code ON pf_codes(code);";
await trial({
  before: codes,
  after: codes + unique,
  seed: pg
    ? "INSERT INTO pf_codes VALUES ('Cafe'),('Cafe'),(NULL),(NULL);"
    : "INSERT INTO pf_codes VALUES ('Cafe'),('CAFÉ'),(NULL),(NULL);",
  alter: unique,
  error: pg ? /23505/ : /ERROR 1062/,
  repair:
    "DELETE FROM pf_codes WHERE code IS NOT NULL; INSERT INTO pf_codes VALUES ('Cafe');",
  counts: ["2"],
});

const parent =
  "CREATE TABLE pf_parent(tenant INT, code INT, PRIMARY KEY(tenant,code));";
const fk =
  "CONSTRAINT fk_pair FOREIGN KEY(tenant,code) REFERENCES pf_parent(tenant,code)";
await trial({
  before: parent + "CREATE TABLE pf_child(tenant INT, code INT);",
  after: parent + "CREATE TABLE pf_child(tenant INT, code INT, " + fk + ");",
  seed: "INSERT INTO pf_parent VALUES (1,10),(2,20); INSERT INTO pf_child VALUES (1,10),(2,20),(1,20),(3,30),(NULL,30),(3,NULL),(NULL,NULL);",
  alter: "ALTER TABLE pf_child ADD " + fk + ";",
  error: pg ? /23503/ : /ERROR 1452/,
  repair: "INSERT INTO pf_parent VALUES (1,20),(3,30);",
  counts: ["2"],
});

const check = "CONSTRAINT amount_range CHECK (amount > 0 AND amount <= 100)";
await trial({
  before: "CREATE TABLE pf_check(amount INT);",
  after: "CREATE TABLE pf_check(amount INT, " + check + ");",
  seed: "INSERT INTO pf_check VALUES (NULL),(-1),(0),(1),(100),(101);",
  alter: "ALTER TABLE pf_check ADD " + check + ";",
  error: pg ? /23514/ : /ERROR 3819/,
  repair: "DELETE FROM pf_check WHERE amount IN (-1,0,101);",
  counts: ["3"],
});

if (pg) {
  // NOT VALID still enforces the CHECK on newly inserted rows.
  const create = "CREATE TABLE pf_legacy(amount INT);";
  const add =
    "ALTER TABLE pf_legacy ADD CONSTRAINT legacy_positive CHECK (amount > 0) NOT VALID;";
  const validate = "ALTER TABLE pf_legacy VALIDATE CONSTRAINT legacy_positive;";
  await trial({
    before: create + add,
    after: create + add + validate,
    setup: create + "INSERT INTO pf_legacy VALUES (-1),(NULL),(1);" + add,
    alter: validate,
    error: /23514/,
    repair: "UPDATE pf_legacy SET amount=1 WHERE amount < 0;",
    counts: ["1"],
  });
}

// Both engines accept a scale reduction that silently changes the value.
// The preflight must block this even though ALTER succeeds.
const money = "CREATE TABLE pf_round(v DECIMAL(10,3));";
execute(money + "INSERT INTO pf_round VALUES (1.234);");
const rounding = await runPreflight(
  money,
  money.replace("10,3", "10,2"),
  target,
  query,
);
assert.equal(rounding.status, "blocked");
assert.ok(rounding.checks.some((c) => c.count === "1"));
execute(changeType("pf_round", "DECIMAL(10,2)"));
assert.equal(execute("SELECT v FROM pf_round;"), "v\n1.23");

console.log(
  dialect,
  version,
  "read-only preflight counts, rejected ALTERs and repaired data passed",
);
