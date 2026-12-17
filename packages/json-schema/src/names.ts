import type { Document } from "./model.js";

// Some JS validators treat inherited properties as supplied inputs and skip
// __proto__ in "properties". Match these names by enumerating the JSON keys.
export function guardNames(doc: Document) {
  for (const key of Object.getOwnPropertyNames(Object.prototype)) {
    if (!Object.hasOwn(doc.properties, key)) continue;
    const pattern = "^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
    (doc.patternProperties ??= {})[pattern] = doc.properties[key];
    delete doc.properties[key];
    if (doc.required?.includes(key)) {
      doc.required = doc.required.filter((k) => k !== key);
      if (!doc.required.length) delete doc.required;
      // At least one enumerated key must equal this name, even when null.
      (doc.allOf ??= []).push({
        not: { propertyNames: { not: { const: key } } },
      });
    }
  }
}
