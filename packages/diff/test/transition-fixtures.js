// A finite cross-product. Each axis varies independently in both directions.
export function states(pg) {
  const definitions = [];
  for (const type of ["INT", "BIGINT"])
    for (const nullable of [true, false])
      for (const value of [undefined, 0, 7])
        for (const check of [false, true])
          for (const index of [false, true]) {
            const qty = [
              type,
              nullable ? "" : " NOT NULL",
              value === undefined ? "" : " DEFAULT " + value,
              check ? " CONSTRAINT ck_qty CHECK(qty >= 0)" : "",
            ].join("");
            const ddl =
              "CREATE TABLE state_a(id INT PRIMARY KEY,qty " +
              qty +
              ")" +
              (pg ? "" : " ENGINE=InnoDB") +
              ";" +
              (index ? "CREATE INDEX ix_qty ON state_a(qty);" : "");
            definitions.push({ ddl, canOmit: nullable || value !== undefined });
          }
  return definitions;
}

// Euler tour of the complete directed graph, including no-op transitions.
// Every step begins in the catalog state verified by the preceding step.
export function tour(size) {
  const next = Array(size).fill(0);
  const stack = [0],
    order = [];
  while (stack.length) {
    const i = stack.at(-1);
    if (next[i] < size) stack.push(next[i]++);
    else order.push(stack.pop());
  }
  return order.reverse();
}

export function textStates(pg) {
  const definitions = [];
  for (const width of [30, 100])
    for (const required of ["", " NOT NULL"])
      for (const value of ["", " DEFAULT 'in stock'"])
        for (const unique of ["", ", CONSTRAINT uq_qty UNIQUE(qty)"])
          for (const check of ["", " CONSTRAINT ck_qty CHECK(length(qty)>0)"]) {
            const ddl = `CREATE TABLE state_a(id INT PRIMARY KEY, qty VARCHAR(${width})${required}${value}${check}${unique})${pg ? "" : " ENGINE=InnoDB"};`;
            definitions.push({ ddl, canOmit: !required || !!value });
          }
  return definitions;
}
