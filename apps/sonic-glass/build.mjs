#!/usr/bin/env node
/**
 * Sonic Glass — Zero-Dependency Single-File Offline Bundler
 * Bundles all ES modules & styles into /home/antigravity/studios/sonic-glass/dist/sonic-glass.html
 * with ZERO external network requests (works cleanly via file:// or HTTP).
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SRC_DIR = path.join(__dirname, 'src');
const DIST_DIR = path.join(__dirname, 'dist');
const OUT_FILE = path.join(DIST_DIR, 'sonic-glass.html');

// Topological dependency order
const MODULE_ORDER = [
  'materials.js',
  'presets.js',
  'fdtd.js',
  'fdtd-webgl.js',
  'fdtd-multiband.js',
  'hrtf.js',
  'cad-primitives.js',
  'raytracer.js',
  'eigenmodes.js',
  'coverage.js',
  'treatment-optimizer.js',
  'ensemble.js',
  'audio-input.js',
  'binaural.js',
  'export-io.js',
  'view3d.js',
  'renderer.js',
  'challenges.js',
  'app.js',
];

/**
 * Strip local ES module import/export syntax so all modules fuse cleanly inside one IIFE scope.
 */
function transformModuleForBundle(source, filename) {
  let code = source;

  // Remove multi-line or single-line local imports
  code = code.replace(/^\s*import\s+[\s\S]*?from\s+['"]\.\/[^'"]+['"];?\s*$/gm, '');

  // Convert `export const|let|var|function|class` -> declaration
  code = code.replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '');

  // Remove trailing `export { ... };` if any
  code = code.replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, '');

  return `\n/* ══════ MODULE: ${filename} ══════ */\n${code.trim()}\n`;
}

function buildHTML(css, bundledJs) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sonic Glass — Architectural Acoustics Wavefield &amp; Binaural Studio</title>
  <style>
${css}
  </style>
</head>
<body>
  <div id="app">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#38e2ff" stroke-width="2" stroke-linecap="round">
            <circle cx="12" cy="12" r="2.6" fill="#38e2ff" />
            <circle cx="12" cy="12" r="6.8" stroke-opacity="0.72" />
            <circle cx="12" cy="12" r="10.4" stroke-dasharray="3 3" stroke-opacity="0.45" />
          </svg>
        </div>
        <div>
          <div class="brand-title">SONIC GLASS</div>
          <div class="brand-sub">WAVEFIELD &amp; BINAURAL STUDIO</div>
        </div>
      </div>

      <nav id="preset-strip" class="preset-strip" aria-label="Architectural Presets"></nav>

      <div class="top-actions">
        <div class="view-mode-switch" role="group" aria-label="Viewport Mode">
          <button class="vm-btn active" data-viewmode="2d" title="2D FDTD Plan &amp; CAD Acoustic Editor">2D Plan</button>
          <button class="vm-btn" data-viewmode="iso3d" title="3D Orbitable Isometric Acoustic Ray &amp; Wavefield Theater">3D Iso</button>
          <button class="vm-btn" data-viewmode="pov" title="1st-Person Listener Head Walkthrough POV (Drag to look, WASD to walk)">POV Walk</button>
        </div>
        <button id="btn-engine-top" class="pill-btn engine-pill active-gpu" title="Toggle WebGL2 GPU (512×320) / CPU (240×150) FDTD Solver">
          <span class="engine-dot"></span>
          <span class="engine-top-label">GPU 512×320</span>
        </button>
        <button id="btn-split" class="pill-btn" title="Compare Bare Untreated vs. Treated Acoustic Architecture">
          <span>◧</span> Split A/B
        </button>
        <button id="btn-clap" class="pill-btn accent-clap" title="Emit acoustic wavefront and audition room impulse clap">
          <span>✦</span> Clap Pulse
        </button>
        <button id="btn-audio" class="pill-btn" title="Start or pause live binaural Web Audio convolution">
          <span class="status-dot"></span>
          <span class="audio-label">Listen Binaural</span>
        </button>
      </div>
    </header>

    <main class="stage" id="stage-dropzone">
      <canvas id="acoustic-canvas" aria-label="Interactive 2D FDTD Acoustic Wavefield and Ray Tracing Viewport"></canvas>

      <div id="drop-overlay" class="drop-overlay" aria-hidden="true">
        <div class="drop-overlay-card">
          <div class="drop-overlay-icon">⬇</div>
          <div class="drop-overlay-title">Drop WAV / Audio File</div>
          <div class="drop-overlay-sub">Loop-audition live through KEMAR 3D binaural room convolution</div>
        </div>
      </div>

      <!-- Left CAD Tool & ISO 354 Material Dock -->
      <aside id="left-dock" class="left-dock" aria-label="CAD Acoustic Tools">
        <div class="glass-panel left-dock-header">
          <span style="font-family:var(--font-mono);font-size:10px;font-weight:700;letter-spacing:0.1em;color:var(--cyan);">CAD &amp; PROBE</span>
          <button id="btn-collapse-left" class="collapse-btn">Hide</button>
        </div>
        <div class="left-dock-body">
          <section class="glass-panel">
            <div class="panel-heading"><span>CAD &amp; Probe Tools</span></div>
            <div class="tool-grid">
              <button class="tool-btn active" data-tool="interact" title="Drag Source/Listener, rotate Head, click space to emit pulse">
                <span class="tool-icon">⌖</span>
                <span>Interact</span>
              </button>
              <button class="tool-btn" data-tool="pulse" title="Click anywhere to emit an acoustic wavefront">
                <span class="tool-icon">◎</span>
                <span>Emit Pulse</span>
              </button>
              <button class="tool-btn" data-tool="draw" title="Click and drag to build a wall or baffle (snaps to vertices; Shift for 15°)">
                <span class="tool-icon">╱</span>
                <span>Draw Wall</span>
              </button>
              <button class="tool-btn" data-tool="brush" title="Click any wall, QRD diffuser, or arc to paint with selected ISO 354 material">
                <span class="tool-icon">◈</span>
                <span>Mat Brush</span>
              </button>
              <button class="tool-btn" data-tool="qrd" title="Click and drag to place a physical Schroeder QRD-N acoustic diffuser (press F to flip side)">
                <span class="tool-icon">▥</span>
                <span>QRD Diffuser</span>
              </button>
              <button class="tool-btn" data-tool="arc" title="Click and drag to build a Convex diffuser or Concave focusing acoustic arc (press F to invert)">
                <span class="tool-icon">◠</span>
                <span>Curved Arc</span>
              </button>
              <button class="tool-btn" data-tool="erase" title="Click any architectural wall, QRD diffuser, or curved arc to remove it">
                <span class="tool-icon">✕</span>
                <span>Erase Wall</span>
              </button>
              <button id="btn-cad-undo" class="tool-btn" title="Undo last CAD wall, QRD, arc, or material edit (Ctrl+Z)" disabled>
                <span class="tool-icon">↶</span>
                <span>Undo</span>
              </button>
            </div>

            <!-- Contextual M14 QRD-N Diffuser Parameters -->
            <div id="cad-qrd-params" class="cad-param-box" style="display:none;">
              <div class="cad-param-header">
                <span>QRD-N DIFFUSER</span>
                <span id="qrd-bw-badge" class="cad-param-badge is-teal">0.5–1.8k</span>
              </div>
              <div class="toggle-chip-group cad-param-chips">
                <button class="chip-btn chip-compact active" data-qrd-n="7" title="7-well prime Quadratic Residue Diffuser (bandwidth f₀..3.5f₀)">N=7</button>
                <button class="chip-btn chip-compact" data-qrd-n="11" title="11-well prime Quadratic Residue Diffuser (bandwidth f₀..5.5f₀)">N=11</button>
                <button class="chip-btn chip-compact" data-qrd-n="13" title="13-well prime Quadratic Residue Diffuser (bandwidth f₀..6.5f₀)">N=13</button>
              </div>
              <div class="cad-param-slider-wrap">
                <div class="cad-param-lbl-row">
                  <span>Design f₀</span>
                  <span id="qrd-freq-val" class="control-val">500 Hz</span>
                </div>
                <input id="qrd-freq-slider" class="slider" type="range" min="500" max="2000" step="50" value="500" aria-label="QRD Design Frequency Hz" />
              </div>
              <div class="cad-param-footer">
                <span id="qrd-depth-val" class="cad-param-hint">Max depth 20 cm</span>
                <button id="btn-qrd-flip" class="chip-btn chip-compact cad-flip-btn" title="Flip active diffusing face normal (Shortcut: F)">Flip Side</button>
              </div>
            </div>

            <!-- Contextual M14 Curved Acoustic Arc Parameters -->
            <div id="cad-arc-params" class="cad-param-box" style="display:none;">
              <div class="cad-param-header">
                <span>CURVED ARC</span>
                <span id="arc-mode-badge" class="cad-param-badge">CONVEX</span>
              </div>
              <div class="toggle-chip-group cad-param-chips">
                <button class="chip-btn chip-compact active" data-arc-mode="convex" title="Convex polycylindrical diffuser — scatters sound evenly">Convex</button>
                <button class="chip-btn chip-compact" data-arc-mode="concave" title="Concave acoustic shell — focuses sound onto a focal spot">Concave</button>
              </div>
              <div class="toggle-chip-group cad-param-chips">
                <button class="chip-btn chip-compact active" data-arc-curve="circular" title="Smooth circular arc (focal distance f = R/2)">Circular</button>
                <button class="chip-btn chip-compact" data-arc-curve="parabolic" title="Exact parabolic shell (focal distance f = L²/16h)">Parabolic</button>
              </div>
              <div class="cad-param-slider-wrap">
                <div class="cad-param-lbl-row">
                  <span>Sagitta Bulge</span>
                  <span id="arc-bulge-val" class="control-val">28%</span>
                </div>
                <input id="arc-bulge-slider" class="slider" type="range" min="10" max="45" step="1" value="28" aria-label="Curved Arc Sagitta Bulge Percent" />
              </div>
            </div>
          </section>

          <section class="glass-panel export-dock-panel">
            <div class="dock-action-stack">
              <button id="btn-open-export" class="export-dock-btn" title="Export DAW-ready Stereo Room IR (.wav), Scaled Vector Blueprint (.svg), or Export/Import Room (.json)">
                <span class="export-dock-icon" aria-hidden="true">⤓</span>
                <span class="export-dock-text">
                  <strong>Export / I/O</strong>
                  <small>IR .wav · SVG · JSON</small>
                </span>
              </button>
              <button id="btn-open-challenges" class="export-dock-btn challenges-dock-btn" title="Open Interactive Guided Acoustics Masterclass &amp; 5 Scored Acoustic Engineering Challenges">
                <span class="export-dock-icon challenges-dock-icon" aria-hidden="true">★</span>
                <span class="export-dock-text">
                  <strong>★ Challenges</strong>
                  <small id="challenges-dock-sub">0/5 · Masterclass</small>
                </span>
              </button>
            </div>
          </section>

          <section class="glass-panel">
            <div class="panel-heading">
              <span>ISO 354 Materials</span>
              <span>63Hz–8kHz</span>
            </div>
            <div id="material-list" class="material-list"></div>
          </section>
        </div>
      </aside>

      <!-- Right Live Telemetry & Binaural Controls HUD -->
      <aside id="right-hud" class="right-hud" aria-label="Acoustic Telemetry HUD">
        <div class="glass-panel" style="display:flex;align-items:center;justify-content:space-between;padding:8px 11px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-family:var(--font-mono);font-size:10px;font-weight:700;letter-spacing:0.1em;color:var(--cyan);">TELEMETRY</span>
            <span id="live-spl" style="font-family:var(--font-mono);font-size:10.5px;color:var(--amber);">72.0 dB</span>
          </div>
          <button id="btn-collapse-hud" class="collapse-btn">Hide</button>
        </div>

        <div class="hud-body">
          <!-- Primary ISO 3382 Metrics -->
          <section class="glass-panel">
            <div class="metrics-grid">
              <div class="metric-card">
                <div class="metric-label"><span>RT60</span><span>EYRING</span></div>
                <div id="val-rt60" class="metric-value cyan">--</div>
                <div id="sub-rt60" class="metric-sub">Sabine --</div>
              </div>
              <div class="metric-card">
                <div class="metric-label"><span>CLARITY</span><span>C80</span></div>
                <div id="val-c80" class="metric-value teal">--</div>
                <div id="sub-c80" class="metric-sub">--</div>
              </div>
              <div class="metric-card">
                <div class="metric-label"><span>EARLY DECAY</span><span>EDT</span></div>
                <div id="val-edt" class="metric-value amber">--</div>
                <div id="sub-edt" class="metric-sub">--</div>
              </div>
              <div class="metric-card">
                <div class="metric-label"><span>SPEECH</span><span>STI</span></div>
                <div id="val-sti" class="metric-value violet">--</div>
                <div id="sub-sti" class="metric-sub">--</div>
              </div>
            </div>
          </section>

          <!-- Schroeder Energy Decay Curve -->
          <section class="glass-panel">
            <div class="panel-heading">
              <span>Schroeder Decay (EDC)</span>
              <span class="chart-legend">
                <span><i class="legend-dot" style="background:#2dd4bf"></i>Room</span>
                <span><i class="legend-dot" style="background:#fbbf24"></i>80ms</span>
              </span>
            </div>
            <div class="chart-wrap">
              <canvas id="schroeder-canvas" class="chart-canvas"></canvas>
            </div>
          </section>

          <!-- Live Frequency Response & Band RT60 -->
          <section class="glass-panel">
            <div class="panel-heading">
              <span>Frequency Response &amp; Band RT60</span>
              <span class="chart-legend">
                <span><i class="legend-dot" style="background:#38e2ff"></i>FR</span>
              </span>
            </div>
            <div class="chart-wrap">
              <canvas id="spectrum-canvas" class="chart-canvas"></canvas>
            </div>
          </section>

          <!-- M16: Acoustic Treatment Auto-Optimizer (Target RT60 Solver) -->
          <section id="optimizer-panel" class="glass-panel">
            <div class="panel-heading">
              <span>Auto-Treat RT60</span>
              <span id="opt-status-badge" class="opt-badge">READY</span>
            </div>
            <div class="toggle-chip-group opt-profile-row">
              <button class="chip-btn chip-compact" data-optprofile="studio" title="Mastering / Mixing Studio · Target 0.30 s, flat 63Hz–8kHz, STI &gt; 0.80, C80 &gt; +6 dB">Studio</button>
              <button class="chip-btn chip-compact active" data-optprofile="speech" title="Voice / Podcast / Lecture Hall · Target 0.55 s, high speech intelligibility STI &gt; 0.75">Speech</button>
              <button class="chip-btn chip-compact" data-optprofile="chamber" title="Chamber Music / Recital Hall · Target 1.20 s, warm balanced C80 -1..+3 dB">Chamber</button>
              <button class="chip-btn chip-compact" data-optprofile="symphony" title="Symphony Concert Hall · Target 1.95 s, lush enveloping reverb + QRD diffusion">Hall</button>
            </div>
            <div class="control-row" style="flex-direction:column;align-items:stretch;gap:2px;margin-bottom:7px;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="control-label">Target RT60</span>
                <span id="opt-target-val" class="control-val">0.55 s · Speech</span>
              </div>
              <input id="opt-target-slider" class="slider" type="range" min="0.25" max="3.00" step="0.05" value="0.55" aria-label="Target RT60 Seconds" />
            </div>
            <div class="toggle-chip-group opt-action-row">
              <button id="btn-opt-solve" class="chip-btn active-teal" title="Solve optimal Bass Trap, Foam/Velvet panel, and Rear QRD Diffuser placement">✦ Solve Treatment</button>
              <button id="btn-opt-revert" class="chip-btn" title="Revert room back to exact pre-optimization walls or bare untreated baseline">Revert Untreated</button>
            </div>
            <div id="opt-result-card" class="opt-result-card" style="display:none;">
              <div class="opt-metrics-row">
                <div class="opt-metric-pill">
                  <span class="opt-metric-lbl">RT60</span>
                  <span id="opt-delta-rt60" class="opt-metric-val cyan">-- → --</span>
                </div>
                <div class="opt-metric-pill">
                  <span class="opt-metric-lbl">STI</span>
                  <span id="opt-delta-sti" class="opt-metric-val violet">-- → --</span>
                </div>
                <div class="opt-metric-pill">
                  <span class="opt-metric-lbl">C80</span>
                  <span id="opt-delta-c80" class="opt-metric-val teal">-- → --</span>
                </div>
              </div>
              <div class="opt-budget-row">
                <span id="opt-area-cost" class="opt-budget-text">0 m² · $0</span>
                <span id="opt-mix-summary" class="opt-mix-text">--</span>
              </div>
            </div>
          </section>

          <!-- M15: Room Eigenmodes, Schroeder Crossover & Bonello Criterion -->
          <section id="modes-panel" class="glass-panel">
            <div class="panel-heading">
              <span>Room Modes · 20–300 Hz</span>
              <span id="bonello-badge" class="bonello-badge is-pass" title="Bonello 1/3-octave modal density criterion">BONELLO PASS</span>
            </div>
            <div class="modes-stat-row">
              <div class="modes-stat-pill" title="Schroeder crossover frequency f_s = 2000 * sqrt(RT60 / V): modal standing waves dominate below f_s">
                <span class="modes-stat-lbl">SCHROEDER f<sub>s</sub></span>
                <span id="val-schroeder" class="modes-stat-val cyan">-- Hz</span>
              </div>
              <div class="modes-stat-pill" title="Effective acoustic bounding volume Lx × Ly × Lz and Listener seat modal balance">
                <span id="val-mode-box" class="modes-stat-lbl">BOX --</span>
                <span id="val-seat-summary" class="modes-stat-val teal">Seat --</span>
              </div>
            </div>
            <div class="bonello-mini-wrap">
              <div class="bonello-mini-header">
                <span id="bonello-summary" class="bonello-summary-text">1/3-Octave Bonello &amp; Seat Response</span>
                <span class="chart-legend" style="gap:6px;">
                  <span><i class="legend-dot" style="background:#2dd4bf"></i>N</span>
                  <span><i class="legend-dot" style="background:#fbbf24"></i>f<sub>s</sub></span>
                </span>
              </div>
              <canvas id="bonello-canvas" class="bonello-mini-canvas" aria-label="Bonello 1/3-Octave Modal Density and Listener Seat Response"></canvas>
            </div>
            <div class="toggle-chip-group modes-filter-row">
              <button class="chip-btn chip-compact active" data-modefilter="all" title="Show Axial, Tangential &amp; Oblique modes">All</button>
              <button class="chip-btn chip-compact" data-modefilter="Axial" title="Axial modes (1D, strongest 0 dB)">Axial</button>
              <button class="chip-btn chip-compact" data-modefilter="Tangential" title="Tangential modes (2D, -3 dB)">Tang</button>
              <button class="chip-btn chip-compact" data-modefilter="Oblique" title="Oblique modes (3D, -6 dB)">Oblq</button>
            </div>
            <div id="modes-list" class="modes-list" role="listbox" aria-label="Room Eigenmodes"></div>
            <div id="mode-active-bar" class="mode-active-bar" style="display:none;">
              <div class="mode-active-info">
                <span id="mode-active-title" class="mode-active-title">(1,0,0) · 20.0 Hz</span>
                <span id="mode-active-seat" class="mode-active-seat">Seat OK</span>
              </div>
              <div class="mode-active-actions">
                <button id="btn-excite-mode" class="chip-btn chip-compact active-teal" title="Set FDTD sine source to this exact eigenfrequency to lock into standing-wave resonance">▶ Excite Mode</button>
                <button id="btn-hide-mode" class="chip-btn chip-compact" title="Hide standing-wave nodal overlay">Hide</button>
              </div>
            </div>
          </section>

          <!-- Multi-Source Ensemble & Orchestra Positioning -->
          <section id="ensemble-panel" class="glass-panel">
            <div class="panel-heading">
              <span>Ensemble &amp; Sources</span>
              <span id="ensemble-badge" class="ensemble-badge">1 / 6 SOLO</span>
            </div>
            <div class="toggle-chip-group ensemble-preset-row">
              <button class="chip-btn chip-compact active" data-ensemble="solo" title="Single Solo acoustic source">Solo</button>
              <button class="chip-btn chip-compact" data-ensemble="quartet" title="String Quartet: 4-source stage arc with real-time wave interference">Quartet</button>
              <button class="chip-btn chip-compact" data-ensemble="chamber" title="Chamber Ensemble: 6-source spatial orchestra with elevated choir &amp; percussion">Chamber</button>
              <button id="btn-add-source" class="chip-btn chip-compact chip-add" title="Add an independent acoustic source (up to 6)">+ Add</button>
            </div>
            <div id="ensemble-source-list" class="ensemble-source-list"></div>
            <div id="ensemble-inspector" class="ensemble-inspector" style="display:none;">
              <div class="inspector-header">
                <span id="inspector-title" class="inspector-title">S1 · Cello</span>
                <span id="inspector-pose" class="inspector-pose">AZ 0° · EL 0°</span>
              </div>
              <div class="inspector-grid">
                <div class="inspector-cell">
                  <div class="inspector-lbl-row">
                    <span>Gain</span>
                    <span id="src-gain-val" class="control-val">100%</span>
                  </div>
                  <input id="src-gain-slider" class="slider" type="range" min="0" max="150" step="5" value="100" aria-label="Selected Source Gain" />
                </div>
                <div class="inspector-cell">
                  <div class="inspector-lbl-row">
                    <span>Phase</span>
                    <span id="src-phase-val" class="control-val">0°</span>
                  </div>
                  <input id="src-phase-slider" class="slider" type="range" min="0" max="345" step="15" value="0" aria-label="Selected Source Phase Degrees" />
                </div>
                <div class="inspector-cell">
                  <div class="inspector-lbl-row">
                    <span>Delay</span>
                    <span id="src-delay-val" class="control-val">0 ms</span>
                  </div>
                  <input id="src-delay-slider" class="slider" type="range" min="0" max="40" step="1" value="0" aria-label="Selected Source Delay Milliseconds" />
                </div>
                <div class="inspector-cell">
                  <div class="inspector-lbl-row">
                    <span>Pitch</span>
                    <span id="src-freq-val" class="control-val">380 Hz</span>
                  </div>
                  <input id="src-freq-slider" class="slider" type="range" min="160" max="620" step="10" value="380" aria-label="Selected Source Excitation Frequency" />
                </div>
              </div>
            </div>
          </section>

          <!-- Live Binaural Convolution Studio -->
          <section id="binaural-panel" class="glass-panel">
            <div class="panel-heading">
              <span>Binaural Convolution</span>
              <span id="hrtf-badge" class="hrtf-badge is-kemar">KEMAR 3D</span>
            </div>
            <div class="control-row">
              <select id="stem-select" class="select-dark" aria-label="Dry Audio Stem"></select>
            </div>
            <input id="audio-file-input" type="file" accept=".wav,.wave,.mp3,.ogg,.flac,.m4a,.aac,.webm,audio/*" hidden />
            <div class="toggle-chip-group" style="margin-bottom:7px;">
              <button id="btn-load-audio" class="chip-btn" title="Load or drag-and-drop a local WAV, MP3, OGG, FLAC, or M4A file to audition live through this room">Load WAV/Audio</button>
              <button id="btn-live-mic" class="chip-btn mic-chip-btn" title="Audition your live microphone through KEMAR 3D room convolution and pulse real-time FDTD waves">
                <span class="mic-dot" aria-hidden="true"></span>
                <span id="mic-btn-label">Live Mic</span>
              </button>
            </div>
            <div id="custom-audio-card" class="custom-audio-card" style="display:none;">
              <div class="custom-audio-header">
                <span id="custom-audio-name" class="custom-audio-name" title="">custom.wav</span>
                <span class="custom-audio-meta-group">
                  <span id="custom-audio-meta" class="custom-audio-meta">WAV · 0.0s</span>
                  <button id="btn-clear-custom" class="custom-clear-btn" title="Remove custom audio and return to built-in stems" aria-label="Remove custom audio">×</button>
                </span>
              </div>
              <canvas id="waveform-sparkline" class="waveform-sparkline-canvas" aria-label="Custom audio waveform sparkline"></canvas>
            </div>
            <div id="input-meter-wrap" class="input-meter-wrap">
              <div class="input-meter-header">
                <span class="input-meter-title">
                  <span>INPUT RMS</span>
                  <span id="mic-fdtd-pill" class="mic-fdtd-pill" style="display:none;">VOICE → FDTD</span>
                </span>
                <span id="input-meter-db" class="input-meter-db">-∞ dB</span>
              </div>
              <div id="input-meter-track" class="input-meter-track" role="meter" aria-label="Input RMS Level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
                <div id="input-meter-fill" class="input-meter-fill"></div>
                <div id="input-meter-peak" class="input-meter-peak"></div>
              </div>
            </div>
            <div id="mic-guard-box" class="mic-guard-box" style="display:none;">
              <div class="mic-guard-row">
                <span id="mic-guard-text" class="mic-guard-text">Headphones recommended · Soft Limiter ON</span>
                <span id="mic-feedback-badge" class="mic-feedback-badge" style="display:none;">ECHO GUARD</span>
              </div>
              <button id="btn-mic-mute" class="chip-btn active-teal mic-mute-btn" title="Mute speaker output to prevent feedback while keeping live voice FDTD waves active">Monitor: Headphones Live</button>
            </div>
            <div id="audio-input-status" class="audio-input-status" role="status" aria-live="polite" style="display:none;"></div>
            <div class="toggle-chip-group" style="margin-bottom:7px;">
              <button id="hrtf-mode-kemar" class="chip-btn active" data-hrtfmode="kemar" title="Measured KEMAR / MIT Structural 3D HRTF with Pinna Notches (N1/N2), 4 kHz Concha Boost &amp; Torso Echo">KEMAR 3D Pinna</button>
              <button id="hrtf-mode-simple" class="chip-btn" data-hrtfmode="simple" title="Classic Woodworth Spherical-Head ITD/ILD + 1-Pole Head Shadow">Simple ITD/ILD</button>
            </div>
            <div class="control-row" style="flex-direction:column;align-items:stretch;gap:2px;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="control-label">Source Elevation</span>
                <span id="elev-val" class="control-val">0° · N1 7.8k</span>
              </div>
              <input id="elev-slider" class="slider" type="range" min="-30" max="60" step="1" value="0" aria-label="Source Elevation Degrees" />
            </div>
            <div class="hrtf-mini-wrap">
              <div class="hrtf-mini-header">
                <span id="hrtf-readout-angles">AZ 0° · EL 0° · ITD 0.00ms</span>
                <span class="chart-legend" style="gap:7px;">
                  <span><i class="legend-dot" style="background:#38e2ff"></i>L</span>
                  <span><i class="legend-dot" style="background:#fbbf24"></i>R</span>
                </span>
              </div>
              <canvas id="hrtf-canvas" class="hrtf-mini-canvas" aria-label="Pinna Left/Right HRTF Transfer Function"></canvas>
            </div>
            <div class="control-row" style="flex-direction:column;align-items:stretch;gap:2px;">
              <div style="display:flex;justify-content:space-between;">
                <span class="control-label">Reverb Wet / Dry Mix</span>
                <span id="wet-val" class="control-val">78%</span>
              </div>
              <input id="wet-slider" class="slider" type="range" min="0" max="100" value="78" />
            </div>
            <div class="control-row" style="margin-top:6px;">
              <div class="toggle-chip-group" style="width:100%;">
                <button id="audio-mode-untreated" class="chip-btn" title="Audition bare untreated room acoustics">Hear A: Bare</button>
                <button id="audio-mode-treated" class="chip-btn active-teal" title="Audition acoustically treated architecture">Hear B: Treated</button>
              </div>
            </div>
          </section>

          <!-- Wavefield & Display Layers -->
          <section class="glass-panel">
            <div class="panel-heading">
              <span>Wavefield &amp; Layers</span>
              <span id="engine-badge" class="engine-badge is-gpu">WebGL2 RGBA32F</span>
            </div>
            <div class="viewmode-panel-block">
              <div class="toggle-chip-group">
                <button class="chip-btn chip-compact active" data-viewmode="2d" title="2D FDTD Plan &amp; CAD Acoustic Editor">2D Plan</button>
                <button class="chip-btn chip-compact" data-viewmode="iso3d" title="3D Orbitable Isometric Acoustic Ray &amp; Wavefield Theater">3D Iso</button>
                <button class="chip-btn chip-compact" data-viewmode="pov" title="1st-Person Listener Head Walkthrough POV">POV Walk</button>
              </div>
              <div id="view3d-controls" class="toggle-chip-group view3d-controls-row" style="display:none;">
                <button id="toggle-3d-ceiling" class="chip-btn chip-compact active" title="Toggle translucent vaulted/coffered ceiling canopy at height H">Ceiling</button>
                <button id="toggle-3d-photons" class="chip-btn chip-compact active" title="Toggle animated glowing acoustic photon pulse beads along 3D rays">Photons</button>
                <button id="btn-3d-reset" class="chip-btn chip-compact" title="Reset 3D camera orbit or POV pitch (Shortcut: R / Double-click)">Reset Cam</button>
              </div>
            </div>
            <div class="toggle-chip-group" style="margin-bottom:7px;">
              <button id="engine-mode-gpu" class="chip-btn active" title="WebGL2 GPU float FBO FDTD solver (512×320)">GPU 512×320</button>
              <button id="engine-mode-cpu" class="chip-btn" title="CPU Float32Array FDTD solver (240×150)">CPU 240×150</button>
            </div>
            <div class="dispersion-block">
              <div class="dispersion-header">
                <span class="control-label">Spectral Dispersion</span>
                <span id="dispersion-legend" class="dispersion-legend">
                  <span class="band-pill band-low" title="Low Bass 125 Hz — Red/Amber">125</span>
                  <span class="band-pill band-mid" title="Mid 1 kHz — Cyan">1k</span>
                  <span class="band-pill band-high" title="High 4 kHz — Violet/Blue">4k</span>
                </span>
              </div>
              <div class="toggle-chip-group">
                <button id="disp-mode-single" class="chip-btn active" data-dispmode="single" title="Single-band HDR broadband FDTD wavefield">Single-Band</button>
                <button id="disp-mode-triband" class="chip-btn" data-dispmode="triband" title="3-band parallel RGB dispersion (125 Hz Red/Amber · 1 kHz Cyan · 4 kHz Violet)">Tri-Band RGB</button>
              </div>
              <div id="band-inspect-row" class="toggle-chip-group band-inspect-row" style="display:none;">
                <button class="chip-btn chip-compact active-rgb" data-bandview="rgb" title="Composite Tri-Band RGB spectral wavefield">RGB</button>
                <button class="chip-btn chip-compact" data-bandview="low" title="Inspect Low Bass 125 Hz band">125Hz</button>
                <button class="chip-btn chip-compact" data-bandview="mid" title="Inspect Mid 1 kHz band">1kHz</button>
                <button class="chip-btn chip-compact" data-bandview="high" title="Inspect High 4 kHz band">4kHz</button>
              </div>
            </div>
            <div class="toggle-chip-group layer-chip-row" style="margin-bottom:7px;">
              <button id="toggle-wave" class="chip-btn chip-compact active">Wavefield</button>
              <button id="toggle-heat" class="chip-btn chip-compact active">Caustics</button>
              <button id="toggle-rays" class="chip-btn chip-compact active">Rays</button>
              <button id="toggle-modes" class="chip-btn chip-compact" title="Toggle Room Eigenmode Standing-Wave Pressure &amp; Nodal Line Overlay">Modes</button>
            </div>
            <!-- M19: Spatial Audience Coverage Heatmap (RT60 / C80 / STI / SPL / EDT Grid Scan) -->
            <div id="coverage-block" class="coverage-block">
              <div class="coverage-header">
                <button id="toggle-coverage" class="chip-btn chip-compact coverage-toggle-btn" title="Toggle 28×18 Spatial Audience Coverage Heatmap (2D Plan &amp; 3D Iso Floor) with Iso-Contours &amp; Best Seat">
                  <span class="cov-dot" aria-hidden="true"></span>
                  <span>Coverage Scan</span>
                </button>
                <span id="coverage-grade-badge" class="coverage-grade-badge is-off" title="Audience Coverage Grade (% seats within ±3 dB, STI ≥ 0.60, C80 ≥ 0 dB)">OFF</span>
              </div>
              <div id="coverage-metric-row" class="toggle-chip-group coverage-metric-row">
                <button class="chip-btn chip-compact active" data-covmetric="c80" title="Clarity C80 (dB) — Green/Cyan sweet spots vs. Purple reverberant dead zones">C80</button>
                <button class="chip-btn chip-compact" data-covmetric="sti" title="Speech Transmission Index (0.0–1.0) — Intelligible speech zones vs. poor pockets">STI</button>
                <button class="chip-btn chip-compact" data-covmetric="spl" title="SPL Uniformity (ΔSPL in dB vs. room mean, ±3 dB band)">SPL</button>
                <button class="chip-btn chip-compact" data-covmetric="edt" title="Local Early Decay Time (EDT in seconds)">EDT</button>
              </div>
              <div id="coverage-kpi-wrap" class="coverage-kpi-wrap" style="display:none;">
                <div class="coverage-kpi-grid">
                  <div class="coverage-kpi-pill" title="Percentage of interior audience seats within ±3 dB of mean SPL">
                    <span class="coverage-kpi-lbl">±3 dB SPL</span>
                    <span id="cov-kpi-spl" class="coverage-kpi-val cyan">--%</span>
                  </div>
                  <div class="coverage-kpi-pill" title="Percentage of interior audience seats achieving Good/Excellent Speech STI ≥ 0.60">
                    <span class="coverage-kpi-lbl">STI ≥ 0.60</span>
                    <span id="cov-kpi-sti" class="coverage-kpi-val violet">--%</span>
                  </div>
                  <div class="coverage-kpi-pill" title="Percentage of interior audience seats achieving crisp Clarity C80 ≥ 0 dB">
                    <span class="coverage-kpi-lbl">C80 ≥ 0dB</span>
                    <span id="cov-kpi-c80" class="coverage-kpi-val teal">--%</span>
                  </div>
                </div>
                <div id="cov-scale-bar" class="coverage-scale-bar" aria-hidden="true"></div>
                <div class="coverage-scale-ticks">
                  <span id="cov-tick-min">-6 dB</span>
                  <span id="cov-tick-mid">0 dB</span>
                  <span id="cov-tick-max">+12 dB</span>
                </div>
                <div class="coverage-best-row">
                  <span id="cov-best-seat" class="coverage-best-text">★ Best Seat --</span>
                  <span id="cov-seat-count" class="coverage-seat-count">-- seats</span>
                </div>
              </div>
            </div>
            <div class="toggle-chip-group" style="margin-bottom:7px;">
              <button class="chip-btn active" data-wavetype="ricker">Gaussian</button>
              <button class="chip-btn" data-wavetype="sine">Sine Tone</button>
              <button class="chip-btn" data-wavetype="impulse">Impulse</button>
            </div>
            <div class="control-row" style="flex-direction:column;align-items:stretch;gap:2px;margin-bottom:8px;">
              <div style="display:flex;justify-content:space-between;">
                <span class="control-label">Excitation Frequency</span>
                <span id="freq-val" class="control-val">380 Hz</span>
              </div>
              <input id="freq-slider" class="slider" type="range" min="20" max="620" value="380" />
            </div>
            <div class="toggle-chip-group">
              <button id="toggle-autopulse" class="chip-btn active">Auto-Pulse</button>
              <button id="btn-clear-waves" class="chip-btn">Clear Waves</button>
              <button id="btn-reset-preset" class="chip-btn">Reset Room</button>
            </div>
          </section>
        </div>
      </aside>

      <!-- M20: Live Active Challenge Floating Telemetry Banner (visible only when a challenge is active) -->
      <section id="challenge-live-banner" class="challenge-live-banner" aria-label="Active Acoustic Challenge" style="display:none;">
        <div class="ch-banner-top">
          <div class="ch-banner-title-group">
            <span id="ch-banner-grade" class="ch-grade-pill is-c">C</span>
            <span id="ch-banner-title" class="ch-banner-title">Active Challenge</span>
            <span id="ch-banner-score" class="ch-banner-score">0 pts</span>
          </div>
          <div class="ch-banner-actions">
            <button id="btn-ch-banner-hint" class="ch-mini-btn" title="Toggle live acoustic hint &amp; physics lesson">Hint / Lesson</button>
            <button id="btn-ch-banner-reset" class="ch-mini-btn" title="Reset active challenge scenario to baseline">Reset</button>
            <button id="btn-ch-banner-modal" class="ch-mini-btn is-gold" title="Open Masterclass &amp; Challenges overview">★ All</button>
            <button id="btn-ch-banner-exit" class="ch-mini-btn is-exit" title="Exit active challenge mode" aria-label="Exit active challenge">×</button>
          </div>
        </div>
        <div id="ch-banner-objectives" class="ch-banner-objectives"></div>
        <div id="ch-banner-hint-box" class="ch-banner-hint-box" style="display:none;">
          <div id="ch-banner-hint-text" class="ch-banner-hint-text"></div>
          <div id="ch-banner-lesson-text" class="ch-banner-lesson-text"></div>
        </div>
      </section>

      <div id="bottom-caption" class="bottom-caption">
        <strong>Sonic Glass</strong><span class="caption-sep">|</span><span>Drag Source &amp; Listener · Click anywhere to emit acoustic waves</span>
      </div>
    </main>

    <!-- M17: Room IR WAV & Architectural JSON/SVG Blueprint Export/Import Modal -->
    <div id="export-modal" class="export-modal" role="dialog" aria-modal="true" aria-labelledby="export-modal-title" aria-hidden="true" style="display:none;">
      <div id="export-modal-backdrop" class="export-modal-backdrop"></div>
      <div class="export-modal-card">
        <div class="export-modal-header">
          <div class="export-modal-title-group">
            <span class="export-modal-kicker">ACOUSTIC DELIVERABLES &amp; BLUEPRINT I/O</span>
            <h2 id="export-modal-title" class="export-modal-title">Export Room IR, SVG Blueprint &amp; JSON</h2>
          </div>
          <div class="export-modal-header-right">
            <span id="export-room-pill" class="export-room-pill">Room</span>
            <button id="btn-close-export" class="export-close-btn" title="Close Export Modal (Esc)" aria-label="Close Export Modal">×</button>
          </div>
        </div>

        <div class="export-modal-grid">
          <!-- Left Column: Stereo IR WAV Export + Lossless JSON Blueprint Export/Import -->
          <div class="export-col">
            <section class="export-section">
              <div class="export-section-head">
                <span>STEREO ROOM IR · DAW CONVOLUTION (.WAV)</span>
                <span class="export-badge is-cyan">-1.0 dBFS</span>
              </div>
              <div class="export-opt-row">
                <span class="export-opt-lbl">Bit Depth</span>
                <div class="toggle-chip-group export-chip-inline">
                  <button class="chip-btn chip-compact active" data-irformat="pcm24" title="24-bit PCM Stereo WAV (Ableton, Logic, Pro Tools, Altiverb, Reaper)">24-bit PCM</button>
                  <button class="chip-btn chip-compact" data-irformat="float32" title="32-bit IEEE Float Stereo WAV (full floating-point precision)">32-bit Float</button>
                </div>
              </div>
              <div class="export-opt-row">
                <span class="export-opt-lbl">Sample Rate</span>
                <div class="toggle-chip-group export-chip-inline">
                  <button class="chip-btn chip-compact active" data-irrate="48000" title="48,000 Hz broadcast / DAW studio standard">48 kHz</button>
                  <button class="chip-btn chip-compact" data-irrate="44100" title="44,100 Hz audio CD / music standard">44.1 kHz</button>
                </div>
              </div>
              <div class="export-opt-row">
                <span class="export-opt-lbl">Room State</span>
                <div class="toggle-chip-group export-chip-inline">
                  <button class="chip-btn chip-compact active-teal" data-irprofile="treated" title="Export acoustically treated room impulse response">Treated</button>
                  <button class="chip-btn chip-compact" data-irprofile="untreated" title="Export bare untreated room impulse response">Bare Untreated</button>
                </div>
              </div>
              <div id="export-ir-spec" class="export-spec-line">Stereo 2ch · 48 kHz · 24-bit PCM · -1.0 dBFS · KEMAR 3D</div>
              <button id="btn-export-wav" class="export-primary-btn">
                <span>⬇</span>
                <span>Download Stereo IR (.wav)</span>
              </button>
            </section>

            <section class="export-section">
              <div class="export-section-head">
                <span>ARCHITECTURAL BLUEPRINT (.JSON)</span>
                <span class="export-badge is-teal">LOSSLESS I/O</span>
              </div>
              <div class="toggle-chip-group export-json-actions">
                <button id="btn-export-json" class="chip-btn active" title="Download complete room geometry, QRD diffusers, arcs, sources &amp; settings as .json">⬇ Download .json</button>
                <button id="btn-copy-json" class="chip-btn" title="Copy serialized room blueprint JSON to clipboard">⧉ Copy JSON</button>
                <button id="btn-import-json-file" class="chip-btn" title="Load a Sonic Glass architectural blueprint .json file from disk">⬆ Load .json</button>
              </div>
              <input id="import-json-input" type="file" accept=".json,application/json" hidden />
              <textarea id="export-json-textarea" class="export-json-textarea" rows="6" spellcheck="false" aria-label="Room Blueprint JSON" placeholder="Exported JSON blueprint appears here — or paste any Sonic Glass JSON blueprint to import..."></textarea>
              <div class="export-json-footer">
                <button id="btn-import-json-apply" class="chip-btn active-teal" title="Validate and restore room geometry, QRD diffusers, curved arcs, ensemble sources &amp; settings from JSON">✦ Apply / Import JSON</button>
                <button id="btn-refresh-json" class="chip-btn" title="Refresh JSON editor from current live room state">↻ Sync Live</button>
              </div>
              <div id="export-io-status" class="export-io-status" role="status" aria-live="polite" style="display:none;"></div>
            </section>
          </div>

          <!-- Right Column: Scaled Vector Architectural SVG Blueprint & Inline Preview -->
          <div class="export-col">
            <section class="export-section export-svg-section">
              <div class="export-section-head">
                <span>SCALED ARCHITECTURAL BLUEPRINT (.SVG)</span>
                <span class="export-badge is-amber">1:20 · 36 px/m</span>
              </div>
              <div class="export-svg-toolbar">
                <div class="toggle-chip-group export-chip-inline">
                  <button id="btn-svg-rays" class="chip-btn chip-compact active" title="Include early-reflection ray paths overlay">Early Rays</button>
                  <button class="chip-btn chip-compact active" data-svgtheme="blueprint" title="Dark obsidian engineering blueprint theme">Dark</button>
                  <button class="chip-btn chip-compact" data-svgtheme="light" title="High-contrast light drafting paper theme for printing">Print Light</button>
                </div>
              </div>
              <div id="export-svg-preview" class="export-svg-preview" aria-label="Inline Architectural Blueprint SVG Preview"></div>
              <div class="toggle-chip-group export-svg-actions">
                <button id="btn-export-svg" class="export-primary-btn is-teal">
                  <span>⬇</span>
                  <span>Download Architectural .svg</span>
                </button>
                <button id="btn-copy-svg" class="chip-btn export-copy-svg-btn" title="Copy raw SVG vector markup to clipboard">⧉ Copy SVG</button>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>

    <!-- M20: Interactive Guided Acoustics Masterclass & Scored Challenges Modal -->
    <div id="challenges-modal" class="export-modal challenges-modal" role="dialog" aria-modal="true" aria-labelledby="challenges-modal-title" aria-hidden="true" style="display:none;">
      <div id="challenges-modal-backdrop" class="export-modal-backdrop"></div>
      <div class="export-modal-card challenges-modal-card">
        <div class="export-modal-header">
          <div class="export-modal-title-group">
            <span class="export-modal-kicker is-amber">GUIDED ACOUSTICS MASTERCLASS · 5 REAL-WORLD CHALLENGES</span>
            <h2 id="challenges-modal-title" class="export-modal-title">Acoustic Engineering Challenges &amp; Physics Lab</h2>
          </div>
          <div class="export-modal-header-right">
            <span id="challenges-summary-pill" class="export-room-pill is-gold">0 / 5 Solved · ★ 0/15</span>
            <button id="btn-ch-reset-all" class="chip-btn chip-compact" title="Clear all saved challenge scores &amp; stars">Reset All</button>
            <button id="btn-close-challenges" class="export-close-btn" title="Close Masterclass Modal (Esc)" aria-label="Close Masterclass Modal">×</button>
          </div>
        </div>

        <div class="challenges-modal-grid">
          <!-- Left Column: 5 Curated Challenges List -->
          <div id="challenges-list" class="challenges-list" role="listbox" aria-label="Acoustic Engineering Challenges"></div>

          <!-- Right Column: Selected Challenge Brief, Live Objectives & Physics Masterclass -->
          <div class="challenges-detail">
            <div class="ch-detail-head">
              <div class="ch-detail-titles">
                <div class="ch-detail-meta-row">
                  <span id="ch-detail-diff" class="ch-diff-pill">Beginner</span>
                  <span id="ch-detail-preset" class="ch-preset-pill">Modern Glass Atrium</span>
                  <div id="ch-detail-tags" class="ch-tags-row"></div>
                </div>
                <h3 id="ch-detail-title" class="ch-detail-title">Tame the Glass Atrium Flutter</h3>
              </div>
              <div class="ch-detail-score-box">
                <span id="ch-detail-grade" class="ch-grade-pill is-c is-lg">C</span>
                <div class="ch-detail-score-meta">
                  <span id="ch-detail-score" class="ch-detail-score-num">0 / 100</span>
                  <span id="ch-detail-stars" class="ch-detail-stars">☆☆☆</span>
                </div>
              </div>
            </div>

            <p id="ch-detail-summary" class="ch-detail-summary"></p>

            <div class="ch-objectives-section">
              <div class="ch-section-head">
                <span>LIVE OBJECTIVE EVALUATOR</span>
                <span id="ch-detail-status-tag" class="ch-status-tag">IN PROGRESS</span>
              </div>
              <div id="ch-detail-objectives" class="ch-objectives-list"></div>
            </div>

            <div class="ch-action-bar">
              <button id="btn-ch-launch" class="export-primary-btn is-gold">
                <span>▶</span>
                <span id="btn-ch-launch-label">Launch Challenge</span>
              </button>
              <button id="btn-ch-toggle-lesson" class="chip-btn" title="Reveal contextual acoustic hint &amp; physics masterclass takeaway">💡 Hint / Physics Lesson</button>
              <button id="btn-ch-reset-one" class="chip-btn" title="Reset this challenge scenario &amp; best score">↻ Reset</button>
            </div>

            <div id="ch-lesson-card" class="ch-lesson-card" style="display:none;">
              <div class="ch-hint-row">
                <span class="ch-hint-badge">LIVE HINT</span>
                <p id="ch-detail-hint" class="ch-hint-copy"></p>
              </div>
              <div class="ch-physics-box">
                <div id="ch-detail-lesson-title" class="ch-physics-title"></div>
                <p id="ch-detail-lesson-body" class="ch-physics-body"></p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <script>
(() => {
  'use strict';
${bundledJs}
})();
  </script>
</body>
</html>
`;
}

function main() {
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const css = fs.readFileSync(path.join(SRC_DIR, 'styles.css'), 'utf8');
  let bundledJs = '';

  for (const mod of MODULE_ORDER) {
    const filePath = path.join(SRC_DIR, mod);
    const raw = fs.readFileSync(filePath, 'utf8');
    bundledJs += transformModuleForBundle(raw, mod);
  }

  // Syntax-check bundled JS via Node vm.Script before emitting HTML
  new vm.Script(`(() => { 'use strict'; ${bundledJs} })();`, { filename: 'sonic-glass-bundle.js' });

  const html = buildHTML(css, bundledJs);

  // Verify ZERO external CDN/network URLs inside the generated bundle
  const externalUrlMatch = html.match(/https?:\/\/[^\s"'<>]+/i);
  if (externalUrlMatch) {
    throw new Error(`External URL found in offline bundle: ${externalUrlMatch[0]}`);
  }

  fs.writeFileSync(OUT_FILE, html, 'utf8');
  const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`[sonic-glass] Built self-contained offline bundle -> ${OUT_FILE} (${kb} KB, 0 external requests)`);
}

main();
