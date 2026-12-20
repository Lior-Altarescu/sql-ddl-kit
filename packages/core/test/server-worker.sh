#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
image=$1
shift
suite=--$1
cache=$(mktemp -d /tmp/ddlkit.XXXXXXXX)
id=""
cleanup() {
  local status=$?
  trap '' INT TERM
  if [[ -s $cache/cid ]]; then
    id=$(cat "$cache/cid")
    docker rm -f "$id" >/dev/null || { echo "Cannot remove $id" >&2; status=1; }
  fi
  rm -rf "$cache"
  return "$status"
}
trap cleanup EXIT
trap "exit 143" TERM
trap "exit 130" INT
unset KIT_DATABASE KIT_SOCKET_DIR
checks() {
  local suite=$2
  case "$suite" in
    --large) node large-live.js "$id" "$1" "$cache"; return 0 ;;
    --migrations|--partition|--constraints|--strict|--table-changes)
      node "${suite#--}-live.js" "$id" "$1"
      return 0 ;;
    --advanced)
      for test in strict partition table-changes migrations constraints; do
        node "$test-live.js" "$id" "$1"
      done
      return 0 ;;
  esac
  if [[ $suite == --commerce ]]; then
    node commerce-live.js "$id" "$1"
    return 0
  fi
  if [[ $suite == --postgis ]]; then
    node postgis-live.js "$id" "$1"
    return 0
  fi
  if [[ $suite == --catalog ]]; then
    node catalog-live.js "$id" "$1"
    node domains-live.js "$id" "$1"
    return 0
  fi
  if [[ $suite == --settings ]]; then
    node settings/catalog.js "$id" "$1" verify
    node settings/check.js "$id" "$1"
    return 0
  fi
  if [[ $suite == --inference ]]; then
    if [[ $1 == postgres:* ]]; then node inference/catalog.js "$id" "$1" verify; fi
    node inference/check.js "$id" "$1"
    node sql-json-live.js "$id" "$1"
    node window-live.js "$id" "$1"
    node subqueries-live.js "$id" "$1"
    node recursive-live.js "$id" "$1"
    node table-functions-live.js "$id" "$1"
    node scope-live.js "$id" "$1"
    if [[ $1 == postgres:* ]]; then node arrays-live.js "$id" "$1"; fi
    return 0
  fi
  if [[ $suite == --semantic ]]; then
    node semantic/catalog.js "$id" "$1" verify
    node semantic/check.js "$id" "$1"
    return 0
  fi
  if [[ $suite == --paths ]]; then
    node paths/check.js "$id" "$1"
    return 0
  fi
  if [[ $suite == --complex ]]; then
    node complex/check.js "$id" "$1" "$cache"
    return 0
  fi
  if [[ $suite == --real ]]; then
    node real/check.js "$id" "$1" "$cache"
    return 0
  fi
  docker exec -i "$id" "${client[@]}" < "$fixture"
  node check-types.js "$id" "$1"
  node check-migration.js "$id" "$1"
  node differential.js "$id" "$1"
  echo "Passed $1"
}
start() {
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
  local image=$1
  if [[ ( $suite == --complex || $suite == --semantic || $suite == --inference || $suite == --settings || $suite == --catalog ) && $1 == postgres:* ]]; then
    image=pgvector/pgvector:pg${1#*:}
  fi
  if [[ $suite == --postgis ]]; then image=postgis/postgis:${1#*:}-3.7; fi
  args=()
  if [[ $suite == --inference || $suite == --semantic ]]; then
    if [[ ${KIT_TRANSPORT:-socket} == socket ]]; then
      export KIT_SOCKET_DIR=$cache/socket
      # Private parent stays 0700. Database UIDs differ across images.
      mkdir "$KIT_SOCKET_DIR"
      chmod 777 "$KIT_SOCKET_DIR"
      env+=(--mount "type=bind,src=$KIT_SOCKET_DIR,dst=/kit")
      if [[ $1 == postgres:* ]]; then
        args=(-c unix_socket_directories=/var/run/postgresql,/kit)
      else
        args=(--socket=/kit/mysql.sock)
        client+=(--socket=/kit/mysql.sock)
      fi
    elif [[ $KIT_TRANSPORT != cli ]]; then echo "Expected socket or cli" >&2; exit 2; fi
  fi
  # Finish container registration before handling cancellation. A signal
  # between daemon creation and stdout would otherwise lose the container ID.
  (trap '' INT TERM; exec docker run --cidfile "$cache/cid" --label sql-ddl-kit.test=core \
    -d --rm --network none "${env[@]}" "$image" "${args[@]}" >/dev/null)
  id=$(cat "$cache/cid")
  for attempt in {1..120}; do
    if docker exec "$id" sh -c 'case $(cat /proc/1/comm) in postgres|mysqld) exit 0;; *) exit 1;; esac' && actual=$(docker exec -i "$id" "${client[@]}" "${version_flags[@]}" <<< 'SELECT VERSION();' 2>/dev/null); then
      echo "$actual"
      expected=${1#*:}
      if [[ $actual != "$expected".* && $actual != "PostgreSQL $expected".* ]]; then
        echo "Expected $1 but connected to $actual" >&2
        exit 1
      fi
      return
    fi
    sleep .5
  done
  docker logs "$id"
  exit 1
}
start "$image"
n=0
for item in "$@";do
  if [[ $item == inference || $item == semantic ]]; then
    n=$((n+1))
    export KIT_DATABASE=kit_$n
    docker exec -i "$id" "${client[@]}" <<<"CREATE DATABASE $KIT_DATABASE;"
    if [[ $n == 1 ]]; then node live-client-check.js "$id" "$image";fi
  fi
  checks "$image" "--$item"
done
