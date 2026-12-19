import type { DdlOptions } from "../ast.js";
import type { Stream } from "./stream.js";

// The same tokens are comma-separated ALTER clauses but adjacent index suffixes.
export function ddlOption(input: Stream, options: DdlOptions) {
  const { eat, fail } = input;
  if (eat("ALGORITHM")) {
    if (options.algorithm) fail("Duplicate ALGORITHM");
    eat("=");
    options.algorithm =
      (["DEFAULT", "COPY", "INPLACE", "INSTANT"] as const).find(eat) ??
      fail("Expected ALGORITHM value");
  } else if (eat("LOCK")) {
    if (options.lock) fail("Duplicate LOCK");
    eat("=");
    options.lock =
      (["DEFAULT", "NONE", "SHARED", "EXCLUSIVE"] as const).find(eat) ??
      fail("Expected LOCK value");
  } else return false;
  return true;
}
export function indexOptions(input: Stream) {
  const options: DdlOptions = {};
  while (ddlOption(input, options)) {
    /* consume consecutive options */
  }
  return options;
}
