#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --workspace=sql-ddl-kit-json-schema --ignore-scripts --pack-destination "$tmp"
file="sql-ddl-kit-json-schema-$(node -p "require('./packages/json-schema/package.json').version").tgz"
bash scripts/scan-package.sh "$tmp/$file"
mv "$tmp/$file" "./$file"
