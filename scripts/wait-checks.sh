#!/usr/bin/env bash
# Wait only for main push runs at this exact source revision.
set -euo pipefail
for workflow in "$@"; do
  while true; do
    status=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$workflow/runs?branch=main&event=push&head_sha=$GITHUB_SHA&per_page=1" \
      --jq '.workflow_runs[0] | if .status=="completed" then .conclusion else "waiting" end')
    case "$status" in
      success) break ;;
      waiting) sleep 30 ;;
      *) echo "$workflow: $status" >&2; exit 1 ;;
    esac
  done
done
