// Each definition routes the default for existing rows to a real partition.
export const partitionCases = [
  ["HASH(c) PARTITIONS 2", "INT NOT NULL DEFAULT 0", "0"],
  [
    "LIST(c) (PARTITION p0 VALUES IN (0), PARTITION p1 VALUES IN (1))",
    "INT NOT NULL DEFAULT 0",
    "0",
  ],
  [
    "RANGE(c) (PARTITION p0 VALUES LESS THAN (1), PARTITION p1 VALUES LESS THAN MAXVALUE)",
    "INT NOT NULL DEFAULT 0",
    "0",
  ],
  [
    "LIST(DAYOFWEEK(c)) (PARTITION p0 VALUES IN (1,2,3,4,5), PARTITION p1 VALUES IN (6,7))",
    "DATE NOT NULL DEFAULT '2024-01-01'",
    "2024-01-01",
  ],
];
