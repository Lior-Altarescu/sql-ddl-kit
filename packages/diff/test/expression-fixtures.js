export function products(pg, storage, expr) {
  return (
    "CREATE TABLE expr_products(id INT PRIMARY KEY,price INT,tax INT,total INT GENERATED ALWAYS AS (" +
    expr +
    ") " +
    storage +
    ")" +
    (pg ? "" : " ENGINE=InnoDB") +
    ";"
  );
}
