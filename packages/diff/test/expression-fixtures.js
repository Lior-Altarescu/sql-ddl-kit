export function sampleTable(pg, storage, expr) {
  return (
    "CREATE TABLE expr_samples(id INT PRIMARY KEY,price INT,tax INT,total INT GENERATED ALWAYS AS (" +
    expr +
    ") " +
    storage +
    ")" +
    (pg ? "" : " ENGINE=InnoDB") +
    ";"
  );
}
