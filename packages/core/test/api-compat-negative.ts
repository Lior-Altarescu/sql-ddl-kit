// Counterexamples compiled in the same program as the two real APIs.
import type {
  Statement,
  MysqlTarget,
  ValidationResult,
  InferenceOptions,
} from "./api-compat-baseline/index.js";

export declare function mysqlOnly(
  sql: string,
  target: MysqlTarget,
): Statement[];
export type MissingOption = Omit<InferenceOptions, "destination">;
export type OptionalResult = Partial<ValidationResult>;
export type AddedOption = InferenceOptions & { extra?: string };
