export const versions = {
  mysql: ["8.4", "9.7", "26.7", "26.10"],
  postgresql: ["18", "19"],
};
export function examples(dialect) {
  const id =
    dialect === "mysql" ? "AUTO_INCREMENT" : "GENERATED ALWAYS AS IDENTITY";
  const before = `CREATE TABLE authors (
  id BIGINT ${id} PRIMARY KEY,
  name VARCHAR(255) NOT NULL
);

CREATE TABLE books (
  id BIGINT ${id} PRIMARY KEY,
  author_id BIGINT NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (author_id) REFERENCES authors(id)
);`;
  const item = `CREATE TABLE book_stock (
  price DECIMAL(9,2) NOT NULL,
  quantity INT NOT NULL
);`;
  return [
    {
      current: before,
      desired: before.replace(
        "  FOREIGN",
        "  status VARCHAR(12) DEFAULT 'new',\n  FOREIGN",
      ),
    },
    {
      current: item,
      desired: item.replace(
        "\n);",
        ",\n  total DECIMAL(12,2) GENERATED ALWAYS AS\n    (price * quantity) STORED\n);",
      ),
    },
    {
      current: "",
      desired:
        "CREATE TABLE books (\n  id INT PRIMARY KEY,\n  CHECK (price >= 0)\n);",
    },
  ];
}
