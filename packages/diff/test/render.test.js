import assert from "node:assert/strict";
import test from "node:test";
import { compareSchemas, previewDDL } from "../dist/analysis.js";

const pg = { dialect: "postgresql", version: "19" };
const my = { dialect: "mysql", version: "26.10" };
const make = (columns, tail = "") =>
  "CREATE TABLE t(" + columns + ") " + tail + ";";
function render(target, before, after) {
  const sql = previewDDL(before, after, target);
  assert.deepEqual(compareSchemas(before + sql, after, target), []);
  return sql;
}
for (const target of [my, pg]) {
  test(target.dialect + " named constraint and index replacement", () => {
    const first = make("id INT, CONSTRAINT positive CHECK (id>0)"),
      second = make("id INT, CONSTRAINT positive CHECK (id>1)");
    assert.match(
      render(target, first, second),
      /DROP (CHECK|CONSTRAINT).*\n.*ADD CONSTRAINT .*CHECK/,
    );
    assert.match(
      render(target, make("id INT, CONSTRAINT uq UNIQUE(id)"), make("id INT")),
      /DROP CONSTRAINT/,
    );
    if (target === my)
      assert.throws(
        () => render(target, make("id INT CHECK(id > 0)"), make("id INT")),
        /unnamed/,
      );
    assert.match(
      render(
        target,
        make("id INT, x INT", "") + "CREATE INDEX ix ON t(x);",
        make("id INT, x INT") + "CREATE INDEX ix ON t(id);",
      ),
      /DROP INDEX.*\nCREATE INDEX/,
    );
    const parent = "CREATE TABLE parent(id INT PRIMARY KEY);";
    const fk = make(
      "id INT, CONSTRAINT link FOREIGN KEY(id) REFERENCES parent(id)",
    );
    const idx = "CREATE INDEX by_parent ON t(id);";
    assert.match(
      render(target, parent + fk + idx, parent + make("id INT") + idx),
      /DROP (FOREIGN KEY|CONSTRAINT)/,
    );
    if (target === my)
      assert.throws(
        () => render(my, parent + fk, parent + make("id INT")),
        /implicit index/,
      );
  });
  test(
    target.dialect + " primary key removal restores the declared nullability",
    () => {
      const from = make("id INT, other INT, CONSTRAINT pk PRIMARY KEY(id)");
      assert.match(
        render(target, from, make("id INT, other INT")),
        /DROP (PRIMARY KEY|CONSTRAINT).*\n.*(DROP NOT NULL|MODIFY COLUMN)/,
      );
      assert.match(
        render(target, from, make("id INT NOT NULL, other INT")),
        /NOT NULL/,
      );
      const replace = make(
        "id INT, other INT, CONSTRAINT pk PRIMARY KEY(id, other)",
      );
      assert.doesNotMatch(
        render(target, from, replace),
        /DROP NOT NULL|MODIFY COLUMN/,
      );
    },
  );
}

test("MySQL modifies attributes without duplicating retained keys and rearranges after adds", () => {
  const before = make("id INT PRIMARY KEY, x INT UNIQUE, y INT");
  const after = make("y INT, id BIGINT PRIMARY KEY, z INT, x BIGINT UNIQUE");
  const sql = render(my, before, after);
  assert.match(sql, /FIRST/);
  assert.match(sql, /AFTER/);
  assert.doesNotMatch(sql, /UNIQUE|PRIMARY/);
  assert.doesNotMatch(
    render(my, make("x INT CHECK(x>0)"), make("x BIGINT CHECK(x>0)")),
    /CHECK/i,
  );
});

test("MySQL table options and partitioning round trip", () => {
  const a = make("id INT", "ENGINE=InnoDB");
  const b = make(
    "id INT",
    "ENGINE=InnoDB COMMENT='abc' PARTITION BY HASH(id) PARTITIONS 2",
  );
  const c = make("id INT", "ENGINE=InnoDB COMMENT='abc'");
  assert.match(render(my, a, b), /PARTITION BY.*\n.*COMMENT/i);
  assert.match(render(my, b, c), /REMOVE PARTITIONING/);
  assert.throws(() => render(my, c, a), /Resetting a table option/);
});

test("PostgreSQL changes type, default and nullability independently", () => {
  const a = make("id INT NOT NULL DEFAULT 2");
  const b = make("id BIGINT DEFAULT 7");
  assert.match(
    render(pg, a, b),
    /DROP DEFAULT.*\n.*TYPE BIGINT.*\n.*DROP NOT NULL.*\n.*SET DEFAULT 7/,
  );
  assert.match(render(pg, make("id INT"), a), /SET NOT NULL/);
  assert.match(
    render(pg, a, make("id BIGINT NOT NULL DEFAULT 2")),
    /DROP DEFAULT.*\n.*TYPE BIGINT.*\n.*SET DEFAULT 2/,
  );
  assert.throws(
    () => render(pg, make("id INT"), make("id INT CONSTRAINT nn NOT NULL")),
    /Named nullability/,
  );
  assert.throws(
    () => render(pg, make("id INT"), make("id INT CONSTRAINT opt NULL")),
    /Unsupported PostgreSQL/,
  );
});

test("PostgreSQL identity and generated column removals follow server semantics", () => {
  const identity = make("id INT GENERATED ALWAYS AS IDENTITY");
  assert.match(
    render(pg, identity, make("id INT")),
    /DROP IDENTITY.*\n.*DROP NOT NULL/,
  );
  assert.doesNotMatch(
    render(pg, identity, make("id INT NOT NULL")),
    /DROP NOT NULL/,
  );
  assert.doesNotMatch(
    render(
      pg,
      make("id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY"),
      make("id INT PRIMARY KEY"),
    ),
    /DROP NOT NULL/,
  );
  const plain = make("id INT, x INT"),
    stored = make("id INT, x INT GENERATED ALWAYS AS (id*2) STORED");
  assert.match(render(pg, stored, plain), /DROP EXPRESSION/);
  assert.throws(
    () => render(pg, stored.replace("STORED", "VIRTUAL"), plain),
    /virtual generated/,
  );
  assert.throws(() => render(pg, plain, stored), /rewriting/);
});
test("PostgreSQL validates rather than replacing NOT VALID checks and propagates parent changes", () => {
  const checked =
    make("id INT") +
    "ALTER TABLE t ADD CONSTRAINT positive CHECK(id>0) NOT VALID;";
  assert.match(
    render(pg, checked, checked.replace(" NOT VALID", "")),
    /VALIDATE CONSTRAINT/,
  );
  const part =
    make("id INT", "PARTITION BY RANGE(id)") +
    "CREATE TABLE p PARTITION OF t FOR VALUES FROM (1) TO (10);";
  assert.throws(
    () => render(pg, part, part.replace("(10)", "(15)")),
    /partition bounds/,
  );
  assert.match(
    render(pg, part, part.replace("id INT", "id INT, flag INT")),
    /^ALTER TABLE "t" ADD COLUMN "flag" INT;$/,
  );
});
test("PostgreSQL propagates inherited constraints exactly once", () => {
  const a =
    make("id INT", "PARTITION BY RANGE(id)") +
    "CREATE TABLE p PARTITION OF t FOR VALUES FROM (1) TO (10);";
  const b = a.replace("id INT", "id INT, CONSTRAINT above_zero CHECK(id>0)");
  assert.match(render(pg, a, b), /^ALTER TABLE "t" ADD CONSTRAINT .*;$/);
  assert.match(render(pg, b, a), /^ALTER TABLE "t" DROP CONSTRAINT .*;$/);
  assert.match(
    render(pg, a, a + "ALTER TABLE p ADD CONSTRAINT local_check CHECK(id>0);"),
    /^ALTER TABLE "p" ADD CONSTRAINT/,
  );
});
test("unsafe shorthand conversions cannot pass a structural replay alone", () => {
  for (const option of ["CHARSET=utf8mb4", "COLLATE=utf8mb4_bin"]) {
    assert.throws(
      () => render(my, make("v TEXT"), make("v TEXT", option)),
      /character set/,
    );
  }
  for (const [a, b] of [
    ["INT", "SERIAL"],
    ["BIGSERIAL", "BIGINT"],
  ]) {
    assert.throws(
      () => render(pg, make("id " + a), make("id " + b)),
      /serial type/,
    );
  }
});
test("session-local object changes never fall through to a permanent table", () => {
  const temp = "CREATE TEMPORARY TABLE t(id INT);";
  assert.match(render(my, temp, ""), /^DROP TEMPORARY TABLE/);
  assert.throws(() => render(pg, temp, ""), /session-local/);
  assert.throws(
    () => render(my, temp, temp.replace("INT", "BIGINT")),
    /session-local/,
  );
});

test("MySQL refuses lossy case changes and intermediate tables without visible columns", () => {
  assert.throws(
    () => render(my, make("id INT, Name TEXT"), make("id INT, name TEXT")),
    /case of a MySQL column/,
  );
  for (const [before, after] of [
    ["x INT", "y INT"],
    ["x INT,y INT", "z INT"],
    ["x INT,h INT INVISIBLE", "h INT INVISIBLE, z INT"],
    ["x INT,h INT INVISIBLE", "x INT INVISIBLE, h INT"],
  ])
    assert.throws(
      () => render(my, make(before), make(after)),
      /last visible MySQL column/,
    );
  assert.match(
    render(my, make("x INT,y INT"), make("x INT INVISIBLE,y INT")),
    /INVISIBLE/i,
  );
});

test("MySQL default-only DDL preserves constraints and temporal syntax", () => {
  const plain = make("x INT CONSTRAINT positive CHECK (x>0)");
  const changed = make("x INT DEFAULT 7 CONSTRAINT positive CHECK (x>0)");
  assert.match(render(my, plain, changed), /ALTER COLUMN .x. SET DEFAULT 7/);
  assert.match(render(my, changed, plain), /MODIFY COLUMN .x. INT/i);
  assert.match(
    render(my, plain, changed.replace("7", "(2+5)")),
    /SET DEFAULT \(2 \+ 5\)/,
  );
  for (const fn of ["CURRENT_TIMESTAMP", "CURRENT_TIMESTAMP()"])
    assert.match(
      render(my, make("x TIMESTAMP"), make("x TIMESTAMP DEFAULT " + fn)),
      /MODIFY COLUMN/,
    );
  const parent = "CREATE TABLE p(id INT PRIMARY KEY);";
  assert.throws(
    () =>
      render(
        my,
        parent + make("x INT REFERENCES p(id)"),
        parent + make("x INT NOT NULL REFERENCES p(id)"),
      ),
    /inline reference/,
  );
});
