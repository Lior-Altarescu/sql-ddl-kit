import assert from "node:assert/strict";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { generateJsonSchema } from "../dist/index.js";

// A row points to a related row which points back. Materialize a finite join
// from the real database and verify that optional back-references terminate.
export function testRelationships(target, run) {
  const pg = target.dialect === "postgresql";
  const table = pg ? '"a~/%#雪"' : "`a~%#雪`";
  const ddl = `
    CREATE TABLE ${table} (id INT PRIMARY KEY, child_id INT);
    CREATE TABLE child (id INT PRIMARY KEY, parent_id INT,
      FOREIGN KEY (parent_id) REFERENCES ${table}(id));
    ALTER TABLE ${table} ADD FOREIGN KEY (child_id) REFERENCES child(id);
    CREATE TABLE overlay (id INT PRIMARY KEY, owner_id INT,
      FOREIGN KEY (owner_id) REFERENCES ${table}(id),
      FOREIGN KEY (owner_id) REFERENCES child(id));
    CREATE TABLE shadowed (id INT PRIMARY KEY, child INT, child_id INT,
      FOREIGN KEY (child_id) REFERENCES child(id));
    CREATE TABLE special (id INT PRIMARY KEY, constructor_id INT, __proto___id INT,
      FOREIGN KEY (constructor_id) REFERENCES child(id),
      FOREIGN KEY (__proto___id) REFERENCES child(id));
  `;
  const json = pg ? "json_build_object" : "JSON_OBJECT";
  const row = JSON.parse(
    run(
      ddl +
        `
    INSERT INTO ${table} VALUES (1,NULL);
    INSERT INTO child VALUES (2,1);
    UPDATE ${table} SET child_id=2;
    SELECT ${json}('id', c.id, 'parent_id',c.parent_id, 'parent',
      ${json}('id',p.id,'child_id',p.child_id,'child',
      ${json}('id',n.id,'parent_id',n.parent_id)))
    FROM child c JOIN ${table} p ON p.id=c.parent_id
    JOIN child n ON p.child_id=n.id;`,
    ),
  );
  const catalog = run(
    pg
      ? `SELECT s.relname,a.attname,t.relname FROM pg_constraint fk
       JOIN pg_class s ON s.oid=fk.conrelid JOIN pg_class t ON t.oid=fk.confrelid
       JOIN pg_attribute a ON a.attrelid=s.oid AND a.attnum=fk.conkey[1]
       WHERE fk.contype='f' AND s.relnamespace=current_schema()::regnamespace;`
      : `SELECT table_name,column_name,referenced_table_name FROM information_schema.key_column_usage
       WHERE table_schema=database() AND referenced_table_name IS NOT NULL;`,
  );
  for (const [draft, Validator] of [
    ["7", Ajv],
    ["2020-12", Ajv2020],
  ]) {
    const result = generateJsonSchema(ddl, {
      ...target,
      draft,
      relationships: "nested",
    });
    const expected = result.relationships.map((fk) =>
      [fk.from[0], fk.columns[0], fk.table[0]].join("\t"),
    );
    assert.deepEqual(catalog.split("\n").sort(), expected.sort());
    assert.equal(
      result.diagnostics.filter((d) => d.code === "UNRESOLVED_RELATIONSHIP")
        .length,
      3,
    );
    const schemas = JSON.parse(JSON.stringify(result.schemas));
    const ajv = new Validator({ strict: true });
    const child = ajv.compile(schemas.child);
    assert.ok(child(row));
    row.parent.child.id = "bad";
    assert.equal(child(row), false);
    row.parent.child.id = 2;
    const special = ajv.compile(schemas.special);
    const flat = { id: 3, constructor_id: 2, __proto___id: 2 };
    assert.ok(special(flat));
    for (const name of ["constructor", "__proto__"]) {
      assert.ok(special({ ...flat, [name]: row }));
      assert.equal(special({ ...flat, [name]: { ...row, id: "bad" } }), false);
    }
    assert.ok(!Object.hasOwn(schemas.overlay.properties, "owner"));
    assert.ok(ajv.compile(schemas.shadowed)({ id: 3, child: 5, child_id: 2 }));
  }
  console.log(
    target.dialect,
    target.version,
    "cyclic join, escaped references, seven foreign keys and name collisions matched both drafts",
  );
}
