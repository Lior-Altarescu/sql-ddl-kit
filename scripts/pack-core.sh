#!/usr/bin/env bash
set -euo pipefail
# Copy to the destination only after the scanner accepts the archive.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --workspace=sql-ddl-kit --pack-destination "$tmp"
file="sql-ddl-kit-$(node -p "require('./packages/core/package.json').version").tgz"
bash scripts/scan-package.sh "$tmp/$file"
mv "$tmp/$file" "./$file"
