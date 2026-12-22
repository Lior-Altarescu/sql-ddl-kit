/** A rendering restriction. Availability describes this blocker only. */
export class MigrationReviewError extends Error {
  constructor(
    readonly reason: string,
    readonly table: string | null = null,
    readonly code:
      | "MANUAL_REVIEW_REQUIRED"
      | "MYSQL_CHARSET_DOWNGRADE"
      | "MYSQL_ENCODING_ATTRIBUTES" = "MANUAL_REVIEW_REQUIRED",
  ) {
    super(reason + " requires manual review");
    this.name = "MigrationReviewError";
  }

  get reviewAvailable() {
    return this.code !== "MANUAL_REVIEW_REQUIRED";
  }
}
