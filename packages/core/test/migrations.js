export function migration({ dialect }) {
  const pg = dialect === "postgresql";
  return `
 CREATE TABLE categories (id INT PRIMARY KEY);
 CREATE TABLE writers (
 id INT PRIMARY KEY,
 dept INT,
 royalty DECIMAL(10,2) DEFAULT 0,
 obsolete TEXT,
 CONSTRAINT positive CHECK (royalty >= 0 AND royalty < 100000),
 CONSTRAINT category_fk FOREIGN KEY (dept) REFERENCES categories(id)
 );
 CREATE INDEX by_category ON writers (dept DESC);
 ALTER TABLE writers ADD COLUMN email VARCHAR(80);
 ALTER TABLE writers RENAME COLUMN dept TO category_id;
 ALTER TABLE writers DROP COLUMN obsolete;
 ALTER TABLE writers ${pg ? "ALTER COLUMN email TYPE" : "MODIFY COLUMN email"} VARCHAR(120);
 ALTER TABLE writers ALTER COLUMN royalty SET DEFAULT 12;
 ALTER TABLE writers RENAME TO contributors;
 CREATE UNIQUE INDEX contributors_email ON contributors (email)${pg ? " WHERE email IS NOT NULL" : ""};
 TRUNCATE TABLE contributors;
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
 CREATE TABLE inventory (id int, cost price, state mood);`
     : `CREATE TABLE inventory (id int, cost DECIMAL(10,2), state ENUM('happy','sad'));`
 }
 CREATE VIEW priced_items AS SELECT id, cost FROM inventory WHERE cost > 0;
 DROP VIEW priced_items;
 DROP TABLE inventory;
 ${pg ? "DROP SEQUENCE book_ids; DROP DOMAIN price; DROP TYPE mood;" : ""}`;
}
