#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
suites=(servers advanced paths semantic inference settings commerce catalog postgis real complex large)
if [[ ${1:-} == --list ]]; then
  printf '%s\n' "${suites[@]}"
  exit 0
fi
if (( $# )); then
  for suite in "$@"; do
    if [[ ! $suite =~ ^[a-z]+$ || " ${suites[*]} " != *" $suite "* ]]; then
      echo "Unknown database suite: $suite" >&2
      exit 2
    fi
  done
  suites=("$@")
fi
for suite in "${suites[@]}"; do
  echo "Running $suite"
  bash servers.sh "--$suite"
done
