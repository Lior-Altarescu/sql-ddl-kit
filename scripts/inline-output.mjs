// Single-line results stay copyable as the last comment in a JS or TS example.
export function inlineOutput(source) {
  const value = source
    .trimEnd()
    .split("\n")
    .findLast((line) => line.includes("// => "));
  const output = value?.match(/(?:^|;\s+)\/\/ => (.+)$/)?.[1];
  if (!output) return;
  const lang =
    output.startsWith("{") || output.startsWith("[")
      ? "json"
      : /^(ALTER TABLE|CREATE TABLE|CREATE INDEX) /.test(output)
        ? "sql"
        : "text";
  return { type: "code", lang, value: output };
}
