import assert from "node:assert/strict";
import { postgresCatalogSQL, postgresTarget } from "sql-ddl-kit";

// Export while public wins, then switch search_path before CREATE TABLE.
// Property declarations in the exported domains stay bound to the original types.
export function extensionComparisons({ run, compare, validate, literal }) {
  run(`
    CREATE SCHEMA clinical;
    CREATE TYPE public.mood AS ENUM ('common');
    CREATE TYPE clinical.mood AS ENUM ('private');
    CREATE DOMAIN public.score AS integer NOT NULL CHECK (VALUE > 0);
    CREATE DOMAIN clinical.score AS integer NOT NULL CHECK (VALUE BETWEEN 5 AND 10);
    CREATE DOMAIN clinical.rank AS clinical.score CHECK (VALUE < 9);
    CREATE DOMAIN clinical.pinned AS public.mood;
  `);
  const target = postgresTarget(JSON.parse(run(postgresCatalogSQL)));
  const ddl = `SET search_path = clinical,public;
    CREATE TABLE public.patients (
      status mood NOT NULL,
      points score,
      rank clinical.rank,
      pinned clinical.pinned NOT NULL,
      embedding public.vector,
      compact public.halfvec(1)
    );`;
  run(ddl);
  const check = validate(ddl, "public.patients", target);
  const base = {
    status: "private",
    points: 5,
    rank: 8,
    pinned: "common",
    embedding: [1],
    compact: [2],
  };
  for (const [change, expected] of [
    [{}, true],
    [{ status: "common" }, false],
    [{ points: 4 }, false],
    [{ points: 10 }, true],
    [{ rank: 9 }, false],
    [{ rank: 4 }, false],
    [{ rank: null }, false],
    [{ pinned: "private" }, false],
    [{ compact: [65519.998] }, true],
    [{ compact: [65519.998046875] }, false],
    [{ compact: [-65520] }, false],
    [{ embedding: [3.4028235677973366e38] }, true],
    [{ embedding: [3.402823567797337e38] }, false],
    [{ embedding: [-4e38] }, false],
    [{ embedding: [] }, false],
    [{ embedding: Array(16000).fill(0) }, true],
    [{ embedding: Array(16001).fill(0) }, false],
  ]) {
    const row = { ...base, ...change };
    const values = Object.values(row).map((v) =>
      literal(Array.isArray(v) ? JSON.stringify(v) : v),
    );
    compare(
      check,
      row,
      "INSERT INTO public.patients VALUES (" + values.join(",") + ")",
      expected,
    );
  }
  assert.equal(run("SELECT count(*) FROM public.patients;"), "0");
}
