#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --workspace=sql-ddl-kit-diff --ignore-scripts --pack-destination "$tmp"
file="sql-ddl-kit-diff-$(node -p "require('./packages/diff/package.json').version").tgz"
bash scripts/scan-package.sh "$tmp/$file"
mv "$tmp/$file" "./$file"
