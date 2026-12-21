#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
suite=${1:---servers}
exec node matrix.js "${suite#--}"
