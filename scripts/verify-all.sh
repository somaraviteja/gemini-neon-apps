#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$ROOT/tools/notes/progress.jsonl"
PROJECTS=("photonic-bench" "resonance-architect" "strata-4d")

for proj in "${PROJECTS[@]}"; do
  dir="$ROOT/apps/$proj"
  ts="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  if [[ ! -f "$dir/package.json" ]]; then
    echo "{\"timestamp\":\"$ts\",\"project\":\"$proj\",\"status\":\"pending\"}" >> "$LOG"
    echo "[$proj] pending (not scaffolded yet)"
    continue
  fi

  echo "=== Verifying apps/$proj ==="
  test_ok="false"
  build_ok="false"
  bundle_bytes=0

  if (cd "$dir" && npm test -- --run >/dev/null 2>&1); then
    test_ok="true"
  fi

  if (cd "$dir" && npm run build >/dev/null 2>&1); then
    build_ok="true"
  fi

  if [[ -f "$dir/dist/index.html" ]]; then
    bundle_bytes="$(stat -c%s "$dir/dist/index.html")"
  fi

  echo "{\"timestamp\":\"$ts\",\"project\":\"$proj\",\"test_ok\":$test_ok,\"build_ok\":$build_ok,\"bundle_bytes\":$bundle_bytes}" >> "$LOG"
  echo "[$proj] test_ok=$test_ok build_ok=$build_ok bundle_bytes=$bundle_bytes"
done
