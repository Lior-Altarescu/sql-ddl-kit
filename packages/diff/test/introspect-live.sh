#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
probe() (
  local image=$1 version=${1#*:} dialect schema
  if [[ "$image" == postgres:* ]]; then
    dialect=postgresql
    schema=ddl_check
    env=(-e POSTGRES_HOST_AUTH_METHOD=trust)
    client=(psql -XqAt -U postgres -v ON_ERROR_STOP=1)
  else
    dialect=mysql
    schema=ddl_check
    env=(--tmpfs /var/lib/mysql:rw,size=1g -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=ddl_check)
    client=(mysql -NBr -uroot ddl_check)
  fi
  id=$(docker run --rm -d --network none "${env[@]}" "$image")
  trap 'docker rm -f "$id" >/dev/null' EXIT
  query() { docker exec -i "$id" "${client[@]}"; }
  for attempt in {1..90}; do
    if docker exec "$id" sh -c 'case $(cat /proc/1/comm) in postgres|mysqld) exit 0;; *) exit 1;; esac' && query <<<'SELECT 1;' &>/dev/null; then break; fi
    sleep 1
  done
  if [[ $dialect == postgresql ]]; then
    query <<'SQL'
CREATE SCHEMA ddl_check;
SET search_path TO ddl_check;
CREATE TABLE owners(id INT PRIMARY KEY);
CREATE TABLE docs(id INT GENERATED ALWAYS AS IDENTITY(START WITH 12) PRIMARY KEY, owner_id INT REFERENCES owners(id), amount numeric(9,2) DEFAULT 0, label text NOT NULL, lower_label text GENERATED ALWAYS AS (lower(label)) STORED, CONSTRAINT valid_amount CHECK(amount>=0));
CREATE INDEX by_label ON docs(label DESC) WHERE amount > 0;
SQL
  else
    query <<'SQL'
CREATE TABLE owners(id INT PRIMARY KEY);
CREATE TABLE docs(id INT AUTO_INCREMENT PRIMARY KEY, owner_id INT, amount decimal(9,2) DEFAULT 0, label text NOT NULL, lower_label text GENERATED ALWAYS AS (lower(label)) STORED, CONSTRAINT valid_amount CHECK(amount>=0), CONSTRAINT owner_fk FOREIGN KEY(owner_id) REFERENCES owners(id), FULLTEXT KEY by_label(label));
CREATE TABLE places (id INT PRIMARY KEY, location POINT NOT NULL, SPATIAL KEY by_location(location));
SQL
  fi
  node test/introspect-live.js "$id" "$dialect" "$version" "$schema"
)
if (( $# )); then for image in "$@";do probe "$image";done
else for image in postgres:18 postgres:19 mysql:8.4 mysql:9.7 mysql:26.7 mysql:26.10; do probe "$image"; done; fi
