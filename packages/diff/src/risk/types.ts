import type { CreateTable, CreateIndex } from "sql-ddl-kit";
export const RiskLevel = Object.freeze({
  LOW: "low",
  MEDIUM: "medium",
  HIGH: "high",
  CRITICAL: "critical",
} as const);
export type RiskLevel = (typeof RiskLevel)[keyof typeof RiskLevel];
export type Conditional = boolean | "conditional";
export const Algorithm = Object.freeze({
  INSTANT: "INSTANT",
  INPLACE: "INPLACE",
  COPY: "COPY",
} as const);
export type Algorithm = (typeof Algorithm)[keyof typeof Algorithm];
export const TableLocks = Object.freeze({
  NONE: "none",
  WRITES_BLOCKED: "writes_blocked",
  READS_AND_WRITES_BLOCKED: "reads_and_writes_blocked",
} as const);
export type TableLocks = (typeof TableLocks)[keyof typeof TableLocks];
interface SharedRisk {
  partitionNamesOnly?: true;
  dataLoss?: boolean;
  requiresTableRebuild?: boolean | null;
  requiresExclusiveLock?: boolean | null;
  level: RiskLevel;
  reasons: string[];
  /** Expected effect on ordinary reads and writes during the main operation. */
  table_locks: TableLocks | null;
}
/** The engine selects the field. Untargeted comparisons have neither. */
export type RiskAssessment = SharedRisk &
  (
    | { algorithm: Algorithm | null; table_rewrite?: never }
    | { table_rewrite: boolean | null; algorithm?: never }
    | { algorithm?: never; table_rewrite?: never }
  );
/** Internal evidence. A scan may accompany a rebuild. */
export interface Profile extends Pick<RiskAssessment, "level" | "reasons"> {
  algorithm: Algorithm | "DEFAULT" | null;
  lock:
    | "DEFAULT"
    | "METADATA"
    | "NONE"
    | "SHARED"
    | "EXCLUSIVE"
    | "ACCESS EXCLUSIVE"
    | "SHARE"
    | "SHARE ROW EXCLUSIVE"
    | "SHARE UPDATE EXCLUSIVE"
    | null;
  mayLoseData?: boolean;
  tableRebuild: Conditional;
  tableScan: Conditional;
  concurrentReads: Conditional;
  concurrentWrites: Conditional;
}
export interface RiskContext {
  table?: CreateTable;
  indexes?: readonly CreateIndex[];
  timeZone?: string;
}
