# Database verification

The current Docker matrix includes MySQL 8.4 LTS, 9.7, 26.7 and 26.10 alongside PostgreSQL 18 and 19. Ten suites cover all six versions, with two additional PostgreSQL suites for catalog discovery and PostGIS. The 64 suite and server combinations are defined in [servers.sh](test/servers.sh).

MySQL 8.4.13 checks include a 436-name function catalog, 286 collations, 151 parser comparisons and 204 inferred view types. The [version notes](../../docs/mysql.md) explain why inline references differ from table constraints.

## Earlier baseline, 17 December 2026

Node 26.3.1 and Docker 29.3.1. Each live suite used disposable containers
with networking disabled. The database clients ran inside the containers.
The real-world migration suites downloaded pinned, checksum-verified SQL
on the host.

## Database comparisons

| Server | Parser acceptance | Seeded validation | Key and storage | Rejected partitions | Inferred view types |
|---|---:|---:|---:|---:|---:|
| MySQL 9.7.4 | 153 | 207 | 100 | 13 | 204 |
| MySQL 26.7.0 | 153 | 207 | 100 | 13 | 204 |
| MySQL 26.10.0 | 153 | 207 | 100 | 13 | 204 |
| PostgreSQL 18.7 | 207 | 214 | 52 | 15 | 202 |
| PostgreSQL 19.0 | 209 | 214 | 52 | 15 | 202 |
| **Total** | **875** | **1,049** | **404** | **69** | **1,016** |

All comparisons above matched. The counts repeat cases across versions.
Suites overlap and measure different behaviors. The partition counts cover
negative cases only. Positive partition tests also checked row routing,
catalog metadata and regenerated SQL.

## How to reproduce

Run the commands from this directory after `npm ci`. Docker image tags can
advance to newer patch versions. Run the suites sequentially in one checkout
because each npm script rebuilds the same output directory.

| Command | Verified behavior |
|---|---|
| `npm run coverage` | 202 tests, 100% of measured lines, branches and functions in the compiled library |
| `npm run test:servers` | Type declarations, migration replay and parser acceptance |
| `npm run test:advanced` | Seeded DDL, constraints, partition routing and advanced ALTER migrations |
| `npm run test:inference` | View types, destination compatibility and conversion risks |
| `npm run test:semantic` | Function signatures, arities and generated-column eligibility |
| `npm run test:settings` | Collations, session settings, signedness and extension types |
| `npm run test:catalog` | Catalog snapshots, enum labels, domain checks, custom modifiers and schema collisions |
| `npm run test:paths` | JSON paths, parameters and generated expressions |
| `npm run test:postgis` | PostGIS 3.7 on both PostgreSQL servers, including 8,500 stock SRIDs each |
| `npm run test:commerce` | 32 seeded order-line tables on each server with exact decimal totals |
| `npm run test:real` | Quartz and Mattermost forward, rollback and reapplication checks |
| `npm run test:complex` | JSON/SHA-256, Temporal, pgvector indexes and nearest-neighbor ordering |
| `npm run test:large` | Zabbix 7.0.9 table, column, index and foreign key comparisons |
| `npm run test:package` | Installed tarball, ESM consumers, TypeScript and catalog CLI |

## Production checks

- [API compatibility](COMPATIBILITY.md) covers 84 TypeScript contracts and 17
  runtime exports. The checked-in baseline corresponds to the local 0.1.0 tarball.
- [Performance budgets](PERFORMANCE.md) check fixed synthetic inputs and repeat
  a suspect result in a fresh process. The previous unoptimized implementation
  failed the schema replay and validation checks.
- [Endurance](ENDURANCE.md) compares memory windows after warmup. A deliberate
  leak in a disposable test copy exceeded the 8 MiB allowance.
- [GitHub Actions](../../.github/workflows/ci.yml) reads the same suite list as
  `npm run test:matrix`. In the original run ten suites covered five servers. Catalog discovery
  and PostGIS each ran on both PostgreSQL versions. This gave 54 suite and
  version combinations. Each server reports its version before tests begin.
  Run `bash test/matrix.sh --list` for valid suite names.


## Interpretation

Code coverage measures executed JavaScript in `dist`. It excludes the CLI,
test harness and SQL executed by the database. Two decoder tests explicitly
exercise a procedure row and an inconclusive probe absent from the packaged
snapshots. Full coverage does not establish complete SQL compatibility.
See [current limitations](README.md#limits) before relying on offline results.
