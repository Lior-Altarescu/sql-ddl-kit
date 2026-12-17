# Performance and memory

Run `npm ci` and `npm run bench` on an idle machine. To change workload size,
try `BENCH_TABLES=5000 BENCH_ROUNDS=3 npm run bench`. Each synthetic table has
six columns, including JSON and a generated decimal, plus a primary key and
two secondary indexes. Each table after the first references the prior table.

`npm run bench:real` uses the same checksum-verified Zabbix 7.0.9 schema as
`npm run test:large`. It extracts the table, index and foreign key statements
from the server SQL archive, omitting seed data and routines. Set `ZABBIX_DEB`
to an absolute archive path to avoid downloading it again.

## Automated regression check

Run `npm run test:performance` on Node 26. It also works on Node 24.13.1.
This check needs `process.threadCpuUsage`. Regular `bench` commands still
use wall time. The gate fixes the workload at 1,000 tables and five timed
samples per stage, regardless of `BENCH_TABLES` and `BENCH_ROUNDS`. A SHA-256
digest identifies each dialect's SQL. A changed workload or missing
measurement fails immediately.

The [checked-in budgets](test/performance.js) use rounded reference values
from Linux x64 runs on Node 24 and 26. The first four columns are median
main-thread CPU milliseconds. The last column is total peak process RSS.

| Dialect | Parse | Generate | Build schema | Validate schema | Peak MiB |
|---|---:|---:|---:|---:|---:|
| MySQL | 105 | 13 | 130 | 190 | 260 |
| PostgreSQL | 115 | 13 | 140 | 215 | 260 |

The gate allows 75% above each CPU budget. To accommodate slower CPUs, the
worker measures the median CPU time to decode 40,000 fixed JSON objects.
It scales the CPU ceilings by that time divided by 9 ms, clamped between
1 and 2. RSS has a fixed 390 MiB ceiling. A breach triggers one repeat
in a fresh process. The same metric must exceed its ceiling twice to fail.
The failure lists measured values and adjusted limits.

This catches large regressions, including repeated full-schema scans.
Thread CPU time excludes scheduler waits and background work. Smaller
slowdowns and wall-time stalls still need review using `npm run bench`.
Keep the reference stable through normal changes. For an intentional
workload or runtime change, run both revisions several times on the same
machine, review the reported CPU and RSS values, then update the reference
and any changed input hashes in a reviewed change. The gate never writes
its own baseline. Run `node --test test/performance.test.js` to verify that
sustained breaches fail and isolated noisy samples recover.

## What the benchmark measures

Each dialect runs in its own Node process. Input loading, one warmup per
operation and explicit garbage collection are outside the timed samples.
Generation starts from an existing AST. Both replay and validation start from
SQL, so adding these timings would count parsing multiple times.

- `medianMs` and `maxMs` describe elapsed wall time. The maximum is the
  slowest observed sample. Throughput uses the median.
- `liveDeltaMiB` is the change in V8 heap after collection with the final
  result still referenced. `releasedDeltaMiB` measures the change from the
  same baseline after dropping that reference and collecting again. JIT
  compilation and caches affect both numbers. Small negative deltas are possible.
- `processPeakMiB` is the cumulative resident memory high-water mark in the
  dialect process through that stage. It includes Node, catalogs, SQL, the
  retained input AST and earlier stages. It cannot identify one operation's
  allocation peak or rule out a slow leak.

## Local results

Node 26.3.1 on Linux under WSL, Intel Core i7-12700H. Times are medians in
milliseconds over five measured runs unless indicated. These are local
observations and should be remeasured for each deployment environment.

| Input | Dialect | Parse | Generate | Build schema | Validate schema | Peak RSS MiB |
|---|---|---:|---:|---:|---:|---:|
| Zabbix, 787 statements | MySQL | 32.89 | 3.49 | 33.64 | 46.41 | 164.71 |
| Zabbix, 787 statements | PostgreSQL | 31.81 | 3.37 | 41.84 | 45.47 | 159.41 |
| 1,000 tables, 3,000 statements | MySQL | 77.20 | 10.69 | 94.17 | 205.18 | 199.95 |
| 1,000 tables, 3,000 statements | PostgreSQL | 89.40 | 10.83 | 99.19 | 169.05 | 191.08 |
| 5,000 tables, 15,000 statements, three runs | MySQL | 342.61 | 50.77 | 509.94 | 578.02 | 386.62 |
| 5,000 tables, 15,000 statements, three runs | PostgreSQL | 413.99 | 64.30 | 476.02 | 776.88 | 383.81 |

Repeated scans for index ownership, key validation and dependency lookup were
replaced with maps. The same 1,000-table benchmark on the pre-change code
gave these medians. The manual wall-time benchmark has no pass threshold.

| Dialect | Parse | Generate | Build schema | Validate schema | Peak RSS MiB |
|---|---:|---:|---:|---:|---:|
| MySQL | 67.15 | 10.07 | 622.74 | 1,561.92 | 211.11 |
| PostgreSQL | 154.77 | 16.72 | 2,398.05 | 4,300.92 | 197.23 |

The PostgreSQL baseline was especially variable. A separate preliminary
run measured 592.54 ms for schema replay and 1,415.68 ms for validation.
Both runs showed faster replay and validation after the changes. MySQL
parsing alone was slower in the paired run. The parser now checks the depth
of the resulting expression tree as well as recursive descent.

At 5,000 tables, the last schema result accounted for roughly 57 MiB of heap
in both dialects, measured by comparing live and released samples. One MySQL
parse sample stayed about 70 MiB above baseline after collection. A follow-up
of 15 parses with the original input AST retained showed 49–118 MiB after
collection and ended at 49 MiB. Heap usage fluctuated even with explicit GC.
Allow headroom for temporary allocations and concurrent calls.
