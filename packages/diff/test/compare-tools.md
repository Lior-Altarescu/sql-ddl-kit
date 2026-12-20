# Local comparison with Skeema and migra

Run this optional check on Linux x86-64 with Docker, Node, curl and uv. The local Docker engine must support sharing Unix sockets through bind mounts. From the repository root, build the workspaces and install the reference tools in a temporary directory. This leaves npm dependencies unchanged.

```bash
set -euo pipefail
npm run build:kit
tools=$(mktemp -d)
trap 'rm -rf "$tools"' EXIT
curl -fsSL https://github.com/skeema/skeema/releases/download/v1.14.2/skeema_1.14.2_linux_amd64.tar.gz -o "$tools/skeema.tar.gz"
echo "3c5424486cd788c0a32568c771389e60d7bd95469fbd37d522d3695be6baba6f  $tools/skeema.tar.gz" | sha256sum -c -
tar -C "$tools" -xzf "$tools/skeema.tar.gz" skeema
uv venv --python 3.13 "$tools/venv"
uv pip install --python "$tools/venv/bin/python" migra==3.0.1663481299 schemainspect==3.1.1663587362 psycopg2-binary==2.9.13 SQLAlchemy==1.4.54 setuptools==80.10.2
PATH="$tools:$tools/venv/bin:$PATH" node packages/diff/test/compare-tools.js
```

Pass `mysql` or `postgresql` as the last argument to limit the run to one dialect. The script prints both SQL plans for each server. Each version runs one combined 12-table migration. It covers column additions and drops, widening and narrowing, nullability, three default changes, an integer type change, a composite index and a unique key.

Each disposable container has networking disabled and uses a socket in a private temporary directory. The test applies the package and peer plans in separate databases. Both must match a third database created directly from the target. It compares column metadata, indexes and two seeded rows per table, then tests an omitted value after removing a default. The peer tools' unsafe flags allow the fixture's intentional drop and narrowing only in these isolated tests.

Skeema 1.14.2 skipped a standalone `CREATE INDEX` in its input directory during a MySQL 8.4 trial. The harness therefore gives Skeema the equivalent inline `KEY` in its table definition. The local package and the database creating the reference schema still receive the standalone statement. This test compares database effects for these cases. It does not establish general feature parity or compare execution cost.
