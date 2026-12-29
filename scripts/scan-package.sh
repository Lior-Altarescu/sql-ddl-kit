#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Inspect the actual npm pack result, including generated JS and declarations.
tar -xzf "${1:?Pass a locally built npm tarball}" -C "$tmp"
bash "$(dirname "$0")/check-identifiers.sh" "$tmp"
gitleaks dir --redact --no-banner "$tmp"
