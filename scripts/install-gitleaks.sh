#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Install Gitleaks for your platform manually.' >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
curl -fsSL --retry 3 -o release.tgz https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
echo '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  release.tgz' | sha256sum -c -
tar -xzf release.tgz gitleaks
install -Dm755 gitleaks "$HOME/.local/bin/gitleaks"
