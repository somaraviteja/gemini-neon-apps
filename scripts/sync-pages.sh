#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$ROOT/optics-studio" "$ROOT/acoustics-studio" "$ROOT/strata-4d" "$ROOT/aerothermal-twin"
mkdir -p "$ROOT/photonic-bench" "$ROOT/lumen-forge" "$ROOT/resonance-architect" "$ROOT/sonic-glass"

# 1. Unified Optics Studio (Photonic Bench + LumenForge)
if [[ -f "$ROOT/apps/photonic-bench/dist/index.html" ]]; then
  cp "$ROOT/apps/photonic-bench/dist/index.html" "$ROOT/optics-studio/cinema-lab.html"
  echo "Synced photonic-bench -> /optics-studio/cinema-lab.html"
fi
if [[ -f "$ROOT/apps/lumen-forge/dist/index.html" ]]; then
  cp "$ROOT/apps/lumen-forge/dist/index.html" "$ROOT/optics-studio/cad-foundry.html"
  echo "Synced lumen-forge -> /optics-studio/cad-foundry.html"
fi

# 2. Unified Acoustics Studio (Resonance Architect + Sonic Glass)
if [[ -f "$ROOT/apps/resonance-architect/dist/index.html" ]]; then
  cp "$ROOT/apps/resonance-architect/dist/index.html" "$ROOT/acoustics-studio/hall-3d.html"
  echo "Synced resonance-architect -> /acoustics-studio/hall-3d.html"
fi
if [[ -f "$ROOT/apps/sonic-glass/dist/index.html" ]]; then
  cp "$ROOT/apps/sonic-glass/dist/index.html" "$ROOT/acoustics-studio/cad-wavefield.html"
  echo "Synced sonic-glass -> /acoustics-studio/cad-wavefield.html"
fi

# 3. Standalone Earth & Urban Microclimate Apps (with injected native Home button)
for app in strata-4d aerothermal-twin; do
  src="$ROOT/apps/$app/dist/index.html"
  if [[ -f "$src" ]]; then
    node "$ROOT/scripts/inject-home-button.mjs" "$src" "$ROOT/$app/index.html"
    echo "Synced $app -> /$app/index.html (with Home button)"
  fi
done

# 4. Backwards-compatible redirects for legacy individual URLs (preserving any #room=... hash)
write_redirect() {
  local dir="$1"
  local target="$2"
  local title="$3"
  cat > "$ROOT/$dir/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Redirecting to $title…</title>
  <meta http-equiv="refresh" content="0; url=$target" />
  <style>body{margin:0;background:#070a10;color:#e2e8f0;font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh}a{color:#38bdf8}</style>
</head>
<body>
  <p>Opening <a id="dest" href="$target">$title</a>…</p>
  <script>
    const target = "$target";
    const h = window.location.hash;
    const finalUrl = (h && h.startsWith("#room=")) ? target.replace(/#.*$/, "") + h : target;
    document.getElementById("dest").href = finalUrl;
    window.location.replace(finalUrl);
  </script>
</body>
</html>
EOF
}

write_redirect "photonic-bench" "../optics-studio/#cinema-lab" "Optics Studio (Cinema Lab)"
write_redirect "lumen-forge" "../optics-studio/#cad-foundry" "Optics Studio (Zemax CAD & GRIN Foundry)"
write_redirect "resonance-architect" "../acoustics-studio/#hall-3d" "Acoustics Studio (3D Parametric Hall)"
write_redirect "sonic-glass" "../acoustics-studio/#cad-wavefield" "Acoustics Studio (CAD & GPU Wavefield)"
echo "Wrote legacy URL redirects -> /optics-studio/ and /acoustics-studio/"
