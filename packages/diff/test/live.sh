#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
probe() (
  local image=$1 dialect version table_query index_query
  version=${image#*:}
  if [[ $image == postgres:* || $image == pgvector/* ]]; then
    version=${version#pg}
    dialect=postgresql
    env=(-e POSTGRES_HOST_AUTH_METHOD=trust)
    client=(psql -XqAt -U postgres -v ON_ERROR_STOP=1)
    index_query="SELECT indexname FROM pg_indexes WHERE tablename='docs' AND indexname='by_flag'"
    table_query="SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='docs' AND column_name='flag'"
  else
    dialect=mysql
    env=(--tmpfs /var/lib/mysql:rw,size=1g -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=ddl_test)
    client=(mysql -NBr -uroot ddl_test)
    index_query="SELECT index_name FROM information_schema.statistics WHERE table_schema=database() AND table_name='docs' AND index_name='by_flag'"
    table_query="SELECT column_name FROM information_schema.columns WHERE table_schema=database() AND table_name='docs' AND column_name='flag'"
  fi
  id=$(docker run --rm -d --network none "${env[@]}" "$image")
  trap 'docker rm -f "$id" >/dev/null' EXIT
  query() { docker exec -i "$id" "${client[@]}" <<<"$1"; }
  for attempt in {1..90}; do
    if docker exec "$id" sh -c 'case $(cat /proc/1/comm) in postgres|mysqld) exit 0;; *) exit 1;; esac' && query 'SELECT 1;' &>/dev/null; then break; fi
    sleep 1
  done
  if [[ -n ${DIFF_SUITES:-} ]]; then
    for suite in $DIFF_SUITES; do
      [[ $suite =~ ^[a-z0-9-]+$ ]] || exit 2
      node "test/$suite.js" "$id" "$dialect" "$version"
    done
    exit 0
  fi
  if [[ ${EXPRESSIONS_ONLY:-} == 1 ]]; then
    node test/expressions-live.js "$id" "$dialect" "$version"
    if [[ ${EXAMPLES_ONLY:-} != 1 ]]; then exit 0; fi
  fi
  if [[ ${EXAMPLES_ONLY:-} == 1 ]]; then node test/examples-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${RISK_ONLY:-} == 1 ]]; then node test/risk-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${MYSQL_COST_ONLY:-} == 1 ]]; then node test/mysql-cost-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${PG_COST_ONLY:-} == 1 ]]; then node test/pg-cost-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${MYSQL_PROGRESS_ONLY:-} == 1 ]]; then node test/mysql-progress-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${SCALE_ONLY:-} == 1 ]]; then node test/scale-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${IMPACT_ONLY:-} == 1 ]]; then node test/impact-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${SCOPE_ONLY:-} == 1 ]]; then node test/scope-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${PREFLIGHT_ONLY:-} == 1 ]]; then node test/preflight-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${LARGE_ONLY:-} == 1 ]]; then node test/large.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ ${INDEX_ONLY:-} == 1 ]]; then node test/index-live.js "$id" "$dialect" "$version"; exit 0; fi
  if [[ $image == postgres:* && ${VERIFY_ONLY:-} != 1 ]]; then
    node test/pg-convergence-live.js "$id" "$dialect" "$version"
    node test/pg-catalog-live.js "$id" "$dialect" "$version"
  fi
  if [[ $dialect == mysql && ${VERIFY_ONLY:-} != 1 ]]; then node test/mysql-programs-live.js "$id" "$dialect" "$version"; fi
  if [[ $image != pgvector/* && ${VERIFY_ONLY:-} != 1 ]]; then node test/index-live.js "$id" "$dialect" "$version"; fi
  if [[ $image != pgvector/* ]]; then node test/verify-live.js "$id" "$dialect" "$version"; fi
  if [[ ${VERIFY_ONLY:-} == 1 ]]; then exit 0; fi
  before='CREATE TABLE docs(id INT PRIMARY KEY);'
  migration='ALTER TABLE docs ADD COLUMN flag INT; CREATE INDEX by_flag ON docs(flag);'
  query "$before INSERT INTO docs(id) VALUES(42);"
  [[ -z $(query "$table_query; $index_query;") ]]
  preview=$(node --input-type=module - "$before" "$migration" "$dialect" "$version" <<'JS'
import { diffSchemas } from './dist/index.js'
const [before, migration, dialect, version] = process.argv.slice(2)
console.log(diffSchemas(before, before + migration, {dialect, version}).sql)
JS
)
  query "$preview"
  found=$(query "$table_query; $index_query;")
  expected=$(node --input-type=module - "$before" "$migration" "$dialect" "$version" <<'JS'
import { diffSchemas } from './dist/index.js'
const [before, migration, dialect, version] = process.argv.slice(2)
for(const change of diffSchemas(before, before + migration, {dialect, version}).risk.changes){
  if (change.kind !== 'add') throw new Error('unexpected change')
  console.log(change.name[0])
}
JS
)
  [[ "$found" == $'flag\nby_flag' && "$found" == "$expected" ]]
  [[ $(query 'SELECT id FROM docs WHERE flag IS NULL;') == 42 ]]
  # Build the desired state independently and compare catalog metadata.
  query 'CREATE TABLE desired(id INT PRIMARY KEY, flag INT); CREATE INDEX desired_flag ON desired(flag);'
  catalog() {
    local table=$1
    local scope="table_schema=database()"
    if [[ $dialect == postgresql ]]; then scope="table_schema='public'"; fi
    query "SELECT column_name,ordinal_position,data_type,is_nullable,column_default FROM information_schema.columns WHERE $scope AND table_name='$table' ORDER BY ordinal_position;"
    if [[ $dialect == postgresql ]]; then
      query "SELECT indisunique,indisprimary,indkey,pg_get_indexdef(indexrelid,1,true) FROM pg_index WHERE indrelid='$table'::regclass ORDER BY indisprimary;"
    else
      query "SELECT non_unique,seq_in_index,column_name,index_type FROM information_schema.statistics WHERE table_schema=database() AND table_name='$table' ORDER BY non_unique,seq_in_index;"
    fi
  }
  actual=$(catalog docs)
  desired=$(catalog desired)
  [[ -n $actual && "$actual" == "$desired" ]]
  local mode=standard
  if [[ $image == pgvector/* ]]; then mode=vector; fi
  node test/catalog.js "$id" "$dialect" "$version" "$mode"
  node test/planning-live.js "$id" "$dialect" "$version" "$mode"
  node test/objects-live.js "$id" "$dialect" "$version"
  node test/render-live.js "$id" "$dialect" "$version"
  if [[ $dialect == mysql ]]; then
    node test/mysql-review-live.js "$id" "$dialect" "$version"
    node test/mysql-semantics-live.js "$id" "$dialect" "$version"
    node test/mysql-populated-live.js "$id" "$dialect" "$version"
    node test/mysql-bundled-live.js "$id" "$dialect" "$version"
  fi
  echo "$image matched desired catalog and preserved existing row"
)
images=(postgres:18 postgres:19 mysql:8.4 mysql:9.7 mysql:26.7 mysql:26.10 pgvector/pgvector:pg18 pgvector/pgvector:pg19)
if [[ ${EXPRESSIONS_ONLY:-} == 1 || ${EXAMPLES_ONLY:-} == 1 || ${RISK_ONLY:-} == 1 || ${SCALE_ONLY:-} == 1 || ${IMPACT_ONLY:-} == 1 || ${SCOPE_ONLY:-} == 1 || ${PREFLIGHT_ONLY:-} == 1 || ${LARGE_ONLY:-} == 1 || ${INDEX_ONLY:-} == 1 || ${VERIFY_ONLY:-} == 1 ]]; then images=(postgres:18 postgres:19 mysql:8.4 mysql:9.7 mysql:26.7 mysql:26.10); fi
if (( $# )); then images=("$@"); fi
for image in "${images[@]}"; do probe "$image"; done
