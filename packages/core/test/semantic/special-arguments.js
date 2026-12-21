// Both the server probe and parser must use the same SQL grammar.
export const specialArguments = {
  EXTRACT: "YEAR FROM x",
  POSITION: "'a' IN x",
  JSON_VALUE: "j,'$.x'",
  CAST: "x AS CHAR",
  CONVERT: "x, CHAR",
  DATE_ADD: "x,INTERVAL 1 DAY",
  DATE_SUB: "x,INTERVAL 1 DAY",
  TIMESTAMPADD: "DAY,1,x",
  TIMESTAMPDIFF: "DAY,x,x",
};

export function probeArgs(name, arity, sample = specialArguments[name]) {
  const expected = ["EXTRACT", "CAST"].includes(name)
    ? 1
    : ["POSITION", "LINESTRING"].includes(name)
      ? 2
      : sample?.split(",").length;
  return sample && expected === arity
    ? sample
    : Array(arity).fill("x").join(",");
}
