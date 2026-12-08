#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPS=("photonic-bench" "resonance-architect" "strata-4d")

mkdir -p "$ROOT/showcase"

for app in "${APPS[@]}"; do
  src="$ROOT/apps/$app/dist/index.html"
  if [[ ! -f "$src" ]]; then
    echo "Skipping $app (missing $src)"
    continue
  fi
  mkdir -p "$ROOT/$app"
  cp "$src" "$ROOT/$app/index.html"
  cp "$src" "$ROOT/showcase/$app.html"
  echo "Synced $app -> /$app/index.html and /showcase/$app.html"
done
