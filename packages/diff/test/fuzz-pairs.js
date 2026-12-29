export const total = 100000;
export function pair(i, dialect) {
  // Coprime multiplier permutes all ordinals. The original VARCHAR width
  // and integer default uniquely encode the case, independent of naming.
  const code = (7919 * i + 41357) % total;
  let seed = (0xc0ffee ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0;
  function rand(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed * n) / 4294967296);
  }
  const pg = dialect === "postgresql",
    q = pg ? '"' : "`";
  const name =
    q +
    ["key", "order", "a.b", "x" + q + q + "y", "item desc", "产品"][rand(6)] +
    q;
  const size = 12 + (code % 400),
    amount = Math.floor(code / 400);
  const engine = pg ? "" : " ENGINE=InnoDB";
  const flags = [
    "",
    " NOT NULL",
    " DEFAULT 'O''Brien'",
    " NOT NULL DEFAULT 'item'",
  ];
  const sourceFlag = flags[rand(flags.length)];
  const base = (width, flag, value, extra) =>
    "CREATE TABLE specimens(id INT PRIMARY KEY, " +
    name +
    " VARCHAR(" +
    width +
    ")" +
    flag +
    ", qty INT DEFAULT " +
    value +
    extra +
    ")" +
    engine +
    ";";
  const ix =
    "CREATE INDEX by_label ON specimens(" +
    name +
    (rand(2) ? ", qty" : "") +
    ");";
  const mode = rand(10);
  const note = ", note " + (rand(2) ? "TEXT" : "BIGINT");
  const check = rand(2) ? ", CONSTRAINT ck_qty CHECK(qty >= 0)" : "";
  const source =
    base(size, sourceFlag, amount, check + (mode === 0 ? note : "")) +
    (mode === 1 ? ix : "");
  if (mode === 2) return { source, desired: source + ix, name, mode };
  if (mode === 3) return { source, desired: source, name, mode };
  const width = rand(2) ? size + 1 + rand(70) : size - 1 - rand(8);
  const desired =
    base(
      width,
      flags[rand(flags.length)],
      rand(2) ? amount : amount + 1,
      check + (mode === 4 ? note : ""),
    ) + (mode >= 7 ? ix : "");
  return { source, desired, name, mode };
}
