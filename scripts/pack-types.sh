#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --workspace=sql-ddl-kit-types --ignore-scripts --pack-destination "$tmp"
file="sql-ddl-kit-types-$(node -p "require('./packages/types/package.json').version").tgz"
bash scripts/scan-package.sh "$tmp/$file"
mv "$tmp/$file" "./$file"
