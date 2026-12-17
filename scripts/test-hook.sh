#!/usr/bin/env bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q
git config user.name 'Hook test'
git config user.email 'test@example.invalid'
git config commit.gpgsign false
git config core.hooksPath "$root/.githooks"
cp "$root/.gitignore" .
git add .gitignore
git commit -qm 'Clean index'
blocked() {
  if git commit -qm 'Unsafe fixture' >result 2>&1; then
    echo 'Hook accepted unsafe commit' >&2
    exit 1
  fi
  grep -qi "$1" result
}
mkdir nested
echo placeholder >nested/.npmrc
git add -f nested/.npmrc
blocked 'ignored files'
git reset -q HEAD
# Stage a fake credential, then remove it only from the working copy.
token="ghp_$(openssl rand -hex 18)"
printf 'token = "%s"\n' "$token" >fixture.txt
git add fixture.txt
echo clean >fixture.txt
blocked 'leaks found'
if grep -Fq "$token" result; then echo 'Unredacted scanner output' >&2; exit 1; fi
git add fixture.txt
git commit -qm 'Clean replacement'
echo 'Clean commits passed. Ignored files and staged secrets blocked. Output redacted.'
