#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
workers=${KIT_JOBS:-3}
[[ $workers =~ ^[1-9][0-9]*$ ]] || { echo "KIT_JOBS must be a positive integer" >&2; exit 1; }
export DIFF_SUITES=${DIFF_SUITES:-transitions-live}
node --input-type=module -e '
  import { expressionTargets } from "../../core/test/expression-targets.js";
  if (!expressionTargets.length) throw Error("No database versions registered");
  for (const { dialect, version } of expressionTargets)
    console.log((dialect === "postgresql" ? "postgres" : dialect) + ":" + version);
' | xargs -n 1 -P "$workers" bash live.sh
