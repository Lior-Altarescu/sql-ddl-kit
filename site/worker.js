import { buildSchema, parse, validateSchema } from "./core/index.js";
import { diffSchemas } from "./diff/index.js";
import { generateJsonSchema } from "./json-schema/index.js";

self.onmessage = ({ data: { current, desired, target, view } }) => {
  try {
    if (!desired.trim()) throw new Error("Enter a desired table definition.");
    if (view === "AST") return postMessage({ value: parse(desired, target) });
    if (view === "Diff") {
      const plan = diffSchemas(current, desired, target);
      return postMessage({
        value: plan.identical ? "No changes." : plan.sql || "Review required.",
        columns: plan.risk.changes
          .filter((c) => c.object === "column")
          .map((c) => ({
            action:
              c.kind === "add"
                ? "Added"
                : c.kind === "drop"
                  ? "Removed"
                  : "Modified",
            name: [...c.table, ...c.name].join("."),
          })),
        risk: plan.risk.changes.flatMap((c) => c.reasons),
      });
    }
    const report = validateSchema(desired, target);
    if (!report.valid)
      return postMessage({
        error: report.diagnostics
          .map((d) => d.code + " · " + d.message)
          .join("\n"),
      });
    if (view === "JSON Schema")
      return postMessage({
        value: generateJsonSchema(desired, target).schemas,
      });
    const value = buildSchema(desired, target).tables.map((table) => ({
      name: table.name.join("."),
      columns: table.columns.map((c) => ({
        name: c.name,
        type: desired.slice(c.dataType.start.offset, c.dataType.end.offset),
      })),
    }));
    postMessage({ value });
  } catch (e) {
    postMessage({ error: e.message || String(e) });
  }
};
