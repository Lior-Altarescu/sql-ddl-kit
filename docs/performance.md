# Measure throughput and memory

Run from a repository checkout on Node 26 after `npm ci`. Use the same machine, Node release and workload for comparisons. Keep database tests and other CPU-heavy work separate from latency measurements.

```sh
npm run bench
BENCH_TABLES=5000 BENCH_ROUNDS=3 npm run bench
npm run bench:real
```

The default synthetic workload has 1,000 tables and 3,000 statements per dialect. Each table contains JSON, a generated decimal and two secondary indexes. All tables after the first reference their predecessor. The real fixture extracts 787 DDL statements from Zabbix 7.0.9 and requires curl and dpkg-deb. Set `ZABBIX_DEB` to an absolute archive path to reuse a verified local copy.

## Read the samples

| Metric | How to interpret it |
| --- | --- |
| `medianMs` | Middle wall time after warmup, useful for comparing the same operation |
| `maxMs` | Slowest observed sample in this run |
| `statementsPerSec` | Input statement count divided by median elapsed seconds |
| `liveDeltaMiB` | Heap change after collection while retaining the latest result |
| `releasedDeltaMiB` | Heap change after dropping the result and collecting again |
| `processPeakMiB` | Cumulative high-water RSS across stages in the dialect process |

Parsing, replay and validation each begin with SQL. Adding their durations counts parsing more than once. Generation alone starts from an existing AST. RSS includes Node, catalogs, retained inputs and previous stages. Small negative heap deltas can follow garbage collection.

## Check for regressions

- `npm run test:performance` compares CPU time and peak RSS on a fixed synthetic workload. A repeated breach in the same metric fails the check. See the [budgets and benchmark report](../packages/core/PERFORMANCE.md).
- `npm run test:endurance` exercises valid and malformed requests in a separate heap-limited process per dialect. Set `ENDURANCE_ITERATIONS=50000` to match the weekly run. See the [memory windows and limitations](../packages/core/ENDURANCE.md).

A passing check can miss small slowdowns and slow leaks. Budget separately for concurrent calls and production input sizes.

[All guides](README.md) · [Database verification](../packages/core/VERIFICATION.md)
