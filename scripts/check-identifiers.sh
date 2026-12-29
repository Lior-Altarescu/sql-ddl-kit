#!/usr/bin/env bash
set -euo pipefail
# Keep the restricted spelling out of the rule itself. Only print filenames.
pattern='ten[a]nt[_-]?id|pa[t]h[_-]?(sha|hash|digest|checksum|md5)'
status=0
if (( $# )); then
  grep -arilE "$pattern" -- "$1" || status=$?
else
  git grep -ailE "$pattern" -- . || status=$?
fi
case $status in
  1) exit 0 ;;
  0) echo "Restricted example identifier found" >&2; exit 1 ;;
  *) exit "$status" ;;
esac
