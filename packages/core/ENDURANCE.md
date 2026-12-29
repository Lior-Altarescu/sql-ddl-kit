# Endurance testing

Run `npm run test:endurance` after `npm ci`. Set
`ENDURANCE_ITERATIONS=50000 npm run test:endurance` for a longer run.
The minimum is 1,000 iterations per dialect. No database connection is
required. The Docker matrix checks server behavior independently.

Each dialect runs in a fresh process with a 128 MiB V8 old-space limit.
After 500 warmup iterations, the default run completes 10,000 iterations
per dialect. Every iteration does all of the following.

- Parse a migration and an indexed hash of a JSON property with a unique table name.
  Every fiftieth request adds a 128 KiB comment to exercise large source strings.
- Generate SQL and replay it. Check table and index counts and the generated
  column in the renamed fixture.
- Validate the original statements.
- Require a SqlSyntaxError on a trailing malformed statement.
  The four cases rotate through a truncated definition, an unterminated
  comment, an unterminated string and an over-depth expression.

The runner drops each result, yields to the event loop and requests garbage
collection at 20 checkpoints. It compares the median of the first five
samples with the median of the last five. Growth over 8 MiB in either V8
heap usage or external memory fails the run. The median dampens individual
GC fluctuations. In a temporary negative control, retaining a 4,000-element
array per iteration grew the heap by 22.47 MiB over 1,000 measured iterations
and correctly failed the check.

Peak RSS includes native allocations, compiled code and reserved pages.
The runner reports it separately because old-space limits do not bound
process RSS. A passing run can miss slow leaks below the threshold, early
retention during warmup and native allocations outside V8 accounting.

## Local results

Node 26.3.1, Linux under WSL, 10,000 measured requests per dialect.
The figures are differences between median windows. Negative growth can
arise from collection timing.

| Dialect | Heap growth MiB | External growth MiB | Peak RSS MiB |
|---|---:|---:|---:|
| MySQL | −0.15 | 0.00 | 161.12 |
| PostgreSQL | −0.08 | 0.00 | 161.29 |

The extended run used the weekly workload on the same Node version while
Docker comparisons ran in parallel. Each process also completed 500 warmups.

| Dialect | Measured requests | Heap growth MiB | External growth MiB | Peak RSS MiB | Elapsed seconds |
|---|---:|---:|---:|---:|---:|
| MySQL | 50,000 | 0.08 | 0.00 | 174.89 | 117.1 |
| PostgreSQL | 50,000 | 0.08 | 0.00 | 162.52 | 157.4 |
