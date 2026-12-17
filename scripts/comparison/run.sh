#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp package.json package-lock.json compare.mjs "$tmp/"
cp ../../docs/comparison.md "$tmp/"
cd "$tmp"
npm ci --ignore-scripts --no-fund --no-audit
node compare.mjs
