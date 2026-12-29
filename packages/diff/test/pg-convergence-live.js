import assert from "node:assert/strict";
import { diffSchemas, introspectSchema } from "../dist/index.js";
import { connectSession } from "./session.js";

const [id, dialect, version] = process.argv.slice(2);
const target = { dialect, version };
const db = connectSession(id, true);
const schema = "pgdiff_convergence";
const capture = () => introspectSchema(db.query, target, schema);
const initial = `
CREATE TABLE parent(id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 label TEXT DEFAULT 'bob' UNIQUE CHECK(label <> ''),
 status VARCHAR(8) CHECK(status IN ('a','b')), payload JSONB DEFAULT '{}', n INT CHECK(n>0),
 y INT GENERATED ALWAYS AS (n+1) STORED);
CREATE TABLE child(id SERIAL PRIMARY KEY, pid INT REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
CREATE INDEX by_status ON parent(lower(status), (payload->>'key'), n DESC NULLS LAST) INCLUDE(label) WHERE label <> '';`;
let created = false;
try {
  await db.execute("CREATE SCHEMA pgdiff_convergence;");
  created = true;
  await db.execute("SET search_path TO pgdiff_convergence;");
  await db.execute(initial);
  await db.execute(
    "INSERT INTO parent(n) VALUES(3); INSERT INTO child(pid) VALUES(1);",
  );
  const snapshot = await capture();
  assert.equal(diffSchemas(snapshot, initial, target).identical, true);
  const changed = initial
    .replace("IDENTITY", "IDENTITY (CACHE 5)")
    .replace("'bob'", "'sam'")
    .replace("n>0", "n>1")
    .replace(") DEFERRABLE", ") ON DELETE CASCADE DEFERRABLE");
  const plan = diffSchemas(snapshot, changed, target, { transaction: true });
  assert.doesNotMatch(plan.sql, /RESTART|DROP TABLE/i);
  await db.execute(plan.sql);
  assert.equal(diffSchemas(await capture(), changed, target).identical, true);
  await db.execute("INSERT INTO parent(n) VALUES(4);");
  assert.deepEqual(
    await db.query("SELECT id,label,y FROM parent ORDER BY id"),
    [
      { id: 1, label: "bob", y: 4 },
      { id: 2, label: "sam", y: 5 },
    ],
  );
  await db.execute("DELETE FROM parent WHERE id=1;");
  assert.deepEqual(await db.query("SELECT * FROM child"), []);
  await db.execute(`DO $$ BEGIN
    INSERT INTO child(pid) VALUES(999);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'missing parent accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END $$;`);
  // Offline migrations can plan trigger DDL. A relation-only snapshot must
  // refuse the same table while the trigger is installed.
  const routine = `CREATE FUNCTION bump() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.n := NEW.n + 1; RETURN NEW; END; $$;`;
  const trigger =
    "CREATE TRIGGER bump_row BEFORE INSERT ON parent FOR EACH ROW EXECUTE FUNCTION bump();";
  const programs = changed + routine + trigger;
  await db.execute(
    diffSchemas(changed, programs, target, { transaction: true }).sql,
  );
  await assert.rejects(capture, /Unsupported catalog object/);
  await db.execute("INSERT INTO parent(label,n) VALUES ('trigger',4);");
  assert.deepEqual(
    await db.query("SELECT n,y FROM parent WHERE label='trigger'"),
    [{ n: 5, y: 6 }],
  );
  await db.execute(
    diffSchemas(programs, changed, target, { transaction: true }).sql,
  );
  assert.equal(diffSchemas(await capture(), changed, target).identical, true);
  await db.execute("ALTER SEQUENCE child_id_seq CACHE 2;");
  assert.doesNotMatch((await capture()).sql, /\bserial\b/i);
} finally {
  if (created) await db.execute("DROP SCHEMA pgdiff_convergence CASCADE;");
  await db.close();
}
