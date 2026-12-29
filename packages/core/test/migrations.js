export function migration({ dialect }) {
  const pg = dialect === "postgresql";
  return `
 CREATE TABLE groups_a (id INT PRIMARY KEY);
 CREATE TABLE entities (
 id INT PRIMARY KEY,
 cat INT,
 royalty DECIMAL(10,2) DEFAULT 0,
 obsolete TEXT,
 CONSTRAINT positive CHECK (royalty >= 0 AND royalty < 100000),
 CONSTRAINT category_fk FOREIGN KEY (cat) REFERENCES groups_a(id)
 );
 CREATE INDEX by_category ON entities (cat DESC);
 ALTER TABLE entities ADD COLUMN email VARCHAR(80);
 ALTER TABLE entities RENAME COLUMN cat TO category_id;
 ALTER TABLE entities DROP COLUMN obsolete;
 ALTER TABLE entities ${pg ? "ALTER COLUMN email TYPE" : "MODIFY COLUMN email"} VARCHAR(120);
 ALTER TABLE entities ALTER COLUMN royalty SET DEFAULT 12;
 ALTER TABLE entities RENAME TO renamed_entities;
 CREATE UNIQUE INDEX contributors_email ON renamed_entities (email)${pg ? " WHERE email IS NOT NULL" : ""};
 TRUNCATE TABLE renamed_entities;
 `;
}
export function objects({ dialect }) {
  const pg = dialect === "postgresql";
  return `
 ${
   pg
     ? `CREATE TYPE mood AS ENUM ('happy', 'sad');
 CREATE DOMAIN price AS NUMERIC(10,2) NOT NULL CHECK (VALUE >= 0);
 CREATE SEQUENCE book_ids AS bigint START WITH 5 INCREMENT BY 2 NO CYCLE;
 CREATE TABLE state_a (id int, cost price, state mood);`
     : `CREATE TABLE state_a (id int, cost DECIMAL(10,2), state ENUM('happy','sad'));`
 }
 CREATE VIEW priced_items AS SELECT id, cost FROM state_a WHERE cost > 0;
 DROP VIEW priced_items;
 DROP TABLE state_a;
 ${pg ? "DROP SEQUENCE book_ids; DROP DOMAIN price; DROP TYPE mood;" : ""}`;
}
