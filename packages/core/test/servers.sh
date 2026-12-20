#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
cache=""
suite=${1:-}
if [[ $suite == --real || $suite == --complex || $suite == --large ]]; then
  cache=$(mktemp -d)
  trap 'rm -rf "$cache"' EXIT
fi
run() (
  set -eu
  if [[ $1 == postgres:* ]]; then
    env=(-e POSTGRES_HOST_AUTH_METHOD=trust)
    client=(psql -U postgres -v ON_ERROR_STOP=1)
    version_flags=(-XqAt)
    fixture=postgresql.sql
  else
    env=(--tmpfs /var/lib/mysql:rw,size=1g -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=ddl_test)
    client=(mysql -uroot ddl_test)
    version_flags=(-NBr)
    fixture=mysql.sql
  fi
  image=$1
  if [[ ( $suite == --complex || $suite == --semantic || $suite == --inference || $suite == --settings || $suite == --catalog ) && $1 == postgres:* ]]; then
    image=pgvector/pgvector:pg${1#*:}
  fi
  if [[ $suite == --postgis ]]; then image=postgis/postgis:${1#*:}-3.7; fi
  id=$(docker run -d --rm --network none "${env[@]}" "$image")
  trap 'docker rm -f "$id" >/dev/null' EXIT
  trap "exit 143" TERM
  trap "exit 130" INT
  for attempt in {1..120}; do
    if docker exec "$id" sh -c 'case $(cat /proc/1/comm) in postgres|mysqld) exit 0;; *) exit 1;; esac' && actual=$(docker exec -i "$id" "${client[@]}" "${version_flags[@]}" <<< 'SELECT VERSION();' 2>/dev/null); then
      echo "$actual"
      expected=${1#*:}
      if [[ $actual != "$expected".* && $actual != "PostgreSQL $expected".* ]]; then
        echo "Expected $1 but connected to $actual" >&2
        exit 1
      fi
      case "$suite" in
        --large) node large-live.js "$id" "$1" "$cache"; exit 0 ;;
        --migrations|--partition|--constraints|--strict|--table-changes)
          node "${suite#--}-live.js" "$id" "$1"
          exit 0 ;;
        --advanced)
          for test in strict partition table-changes migrations constraints; do
            node "$test-live.js" "$id" "$1"
          done
          exit 0 ;;
      esac
      if [[ $suite == --commerce ]]; then
        node commerce-live.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --postgis ]]; then
        node postgis-live.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --catalog ]]; then
        node catalog-live.js "$id" "$1"
        node domains-live.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --settings ]]; then
        node settings/catalog.js "$id" "$1" verify
        node settings/check.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --inference ]]; then
        if [[ $1 == postgres:* ]]; then node inference/catalog.js "$id" "$1" verify; fi
        node inference/check.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --semantic ]]; then
        node semantic/catalog.js "$id" "$1" verify
        node semantic/check.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --paths ]]; then
        node paths/check.js "$id" "$1"
        exit 0
      fi
      if [[ $suite == --complex ]]; then
        node complex/check.js "$id" "$1" "$cache"
        exit 0
      fi
      if [[ $suite == --real ]]; then
        node real/check.js "$id" "$1" "$cache"
        exit 0
      fi
      docker exec -i "$id" "${client[@]}" < "$fixture"
      node check-types.js "$id" "$1"
      node check-migration.js "$id" "$1"
      node differential.js "$id" "$1"
      echo "Passed $1"
      exit 0
    fi
    sleep 1
  done
  docker logs "$id"
  exit 1
)
if [[ $suite == --catalog || $suite == --postgis ]]; then run postgres:18; run postgres:19; exit 0; fi
for image in postgres:18 postgres:19 mysql:8.4 mysql:9.7 mysql:26.7 mysql:26.10; do run "$image"; done
