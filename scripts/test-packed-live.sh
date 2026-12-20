#!/usr/bin/env bash
# Called by test-kit.mjs after all four tarballs passed the consumer checks.
set -euo pipefail
consumer=${1:?temporary consumer directory required}
test -f "$consumer/node_modules/sql-ddl-kit-diff/package.json"
# Only the test runner needs Ajv. Never link a workspace package here.
for validator in ajv ajv-formats; do
  ln -s "$PWD/node_modules/$validator" "$consumer/node_modules/$validator"
done
mkdir -p "$consumer"/{diff/test,core/test/complex,json-schema/test}
cp -r packages/diff/examples "$consumer/diff/"
cp packages/diff/test/{examples-live.js,session.js,live.sh} "$consumer/diff/test/"
cp packages/diff/test/expression-fixtures.js "$consumer/diff/test/"
sed 's|"../dist/index.js"|"sql-ddl-kit-diff"|g' packages/diff/test/expressions-live.js > "$consumer/diff/test/expressions-live.js"
cp -r packages/core/test/{large-fixture.js,real} "$consumer/core/test/"
cp packages/core/test/complex/path-*.sql "$consumer/core/test/complex/"
for file in packages/json-schema/test/{live,json-cases,extensions-live,numeric-live,relationships-live}.js; do
  sed 's|"../dist/index.js"|"sql-ddl-kit-json-schema"|g' "$file" > "$consumer/json-schema/test/${file##*/}"
done
cd "$consumer"
# Each process owns its own containers and cleanup. Bound fan-out on small hosts.
workers=${KIT_JOBS:-3}
[[ $workers =~ ^[1-6]$ ]] || { echo "Expected KIT_JOBS=1..6" >&2; exit 2; }
printf '%s\n' postgres:18 postgres:19 mysql:8.4 mysql:9.7 mysql:26.7 mysql:26.10 |
  xargs -n1 -P "$workers" bash -ec '
    EXAMPLES_ONLY=1 EXPRESSIONS_ONLY=1 bash diff/test/live.sh "$1"
    node json-schema/test/live.js "$1"
  ' packed
