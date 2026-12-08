#!/usr/bin/env node
/**
 * Mission Control Dashboard Generator
 *
 * Builds a completely self-contained, offline HTML dashboard at:
 *   /home/antigravity/studios/orchestrator/dist/mission-control.html
 *
 * Embeds:
 *  - All 3 studios' test results, build metrics, Visual QA gates, FPS, and pixel stats
 *  - Base64-encoded Playwright PNG screenshots (Desktop, Preset #2, Mobile) with interactive switcher & zoom lightbox
 *  - M1-M20 interactive milestone matrices parsed from each studio's MILESTONES.json
 *  - Autonomous Next-Milestone Dispatch Queue & Resume Contract from scheduler_state.json
 *  - Quota / Backoff State Machine gauges (5h rolling window, weekly budget, cooldown)
 *  - Pure inline SVG telemetry timeline plotted from telemetry.jsonl
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStudioMilestones } from './lib/milestones.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REGISTRY = path.join(__dirname, 'registry.json');

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function readJsonlSafe(filePath, limit = 40) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const slice = lines.slice(-limit);
    const out = [];
    for (const line of slice) {
      try {
        out.push(JSON.parse(line));
      } catch {
        /* ignore malformed line */
      }
    }
    return out;
  } catch {
    return [];
  }
}

function imageToDataUri(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
  } catch {
    return String(iso);
  }
}

function renderTelemetrySvg(telemetry) {
  const width = 920;
  const height = 190;
  const pad = { top: 20, right: 24, bottom: 32, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  if (!telemetry.length) {
    return `<svg viewBox="0 0 ${width} ${height}" class="telemetry-svg" role="img" aria-label="Telemetry Timeline">
      <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="rgba(15,23,42,0.55)" />
      <text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#64748b" font-size="13" font-family="ui-monospace,monospace">No telemetry runs recorded yet — execute scheduler.mjs --once to populate timeline.</text>
    </svg>`;
  }

  const maxDur = Math.max(1000, ...telemetry.map((t) => Number(t.durationMs || 0)));
  const maxMilestones = Math.max(60, ...telemetry.map((t) => Number(t.milestonesTotal || 60)));

  const xAt = (idx) => {
    if (telemetry.length === 1) return pad.left + plotW / 2;
    return pad.left + (idx / (telemetry.length - 1)) * plotW;
  };
  const yDur = (ms) => pad.top + plotH - (Math.min(ms, maxDur) / maxDur) * plotH;
  const yMs = (done) => pad.top + plotH - (Math.min(done, maxMilestones) / maxMilestones) * plotH;

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const y = (pad.top + plotH * (1 - f)).toFixed(1);
      const label = `${Math.round((maxDur * f) / 1000)}s`;
      return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.12)" stroke-dasharray="3 4"/>
      <text x="${pad.left - 8}" y="${Number(y) + 4}" text-anchor="end" fill="#64748b" font-size="10" font-family="ui-monospace,monospace">${label}</text>`;
    })
    .join('');

  const durPoints = telemetry.map((t, i) => `${xAt(i).toFixed(1)},${yDur(t.durationMs || 0).toFixed(1)}`).join(' ');
  const msPoints = telemetry.map((t, i) => `${xAt(i).toFixed(1)},${yMs(t.milestonesDone || 0).toFixed(1)}`).join(' ');

  const areaPath =
    telemetry.length > 1
      ? `M ${xAt(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${durPoints.replace(/ /g, ' L ')} L ${xAt(telemetry.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`
      : '';

  const dots = telemetry
    .map((t, i) => {
      const cx = xAt(i).toFixed(1);
      const cy = yDur(t.durationMs || 0).toFixed(1);
      const color = t.studiosFailed > 0 ? '#f43f5e' : t.studiosGreen > 0 ? '#34d399' : '#38bdf8';
      return `<circle cx="${cx}" cy="${cy}" r="4" fill="${color}" stroke="#0b1120" stroke-width="1.5">
        <title>${escHtml(fmtTime(t.timestamp))} | green=${t.studiosGreen} failed=${t.studiosFailed} | ${(t.durationMs / 1000).toFixed(1)}s | milestones=${t.milestonesDone}/${t.milestonesTotal}</title>
      </circle>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${width} ${height}" class="telemetry-svg" role="img" aria-label="Telemetry Timeline">
    <defs>
      <linearGradient id="durGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.32"/>
        <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.0"/>
      </linearGradient>
    </defs>
    ${gridLines}
    ${areaPath ? `<path d="${areaPath}" fill="url(#durGrad)" />` : ''}
    ${telemetry.length > 1 ? `<polyline points="${durPoints}" fill="none" stroke="#38bdf8" stroke-width="2" />` : ''}
    ${telemetry.length > 1 ? `<polyline points="${msPoints}" fill="none" stroke="#a78bfa" stroke-width="2" stroke-dasharray="5 3" />` : ''}
    ${dots}
    <g transform="translate(${pad.left}, ${height - 10})" font-size="10.5" font-family="ui-monospace,monospace" fill="#94a3b8">
      <rect x="0" y="-8" width="10" height="3" fill="#38bdf8"/><text x="15" y="-4">Cycle Duration (s)</text>
      <rect x="155" y="-8" width="10" height="3" fill="#a78bfa"/><text x="170" y="-4">Milestones Completed (${telemetry[telemetry.length - 1]?.milestonesDone ?? 0}/${maxMilestones})</text>
      <circle cx="395" cy="-6" r="3.5" fill="#34d399"/><text x="404" y="-4">Pass</text>
      <circle cx="455" cy="-6" r="3.5" fill="#f43f5e"/><text x="464" y="-4">Fail</text>
    </g>
  </svg>`;
}

function buildHtml(payload) {
  const { generatedAt, studios, state, qaReport, telemetry, fleet } = payload;

  const fleetStatusClass =
    fleet.failedStudios > 0
      ? 'badge-fail'
      : fleet.greenStudios === fleet.totalStudios && fleet.totalStudios > 0
        ? 'badge-pass'
        : 'badge-warn';
  const fleetStatusText =
    fleet.failedStudios > 0
      ? 'GATE FAILURE DETECTED'
      : fleet.greenStudios === fleet.totalStudios && fleet.totalStudios > 0
        ? 'ALL 3 STUDIOS NOMINAL'
        : `${fleet.greenStudios}/${fleet.totalStudios} STUDIOS READY`;

  const win5h = state?.rolling5hWindow || { runsInWindow: 0, maxRunsPerWindow: 20, nextResetIso: null };
  const week = state?.weeklyBudget || { runsThisWeek: 0, maxRunsPerWeek: 200, nextResetIso: null };
  const backoff = state?.backoff || { consecutiveFailures: 0, currentDelaySec: 0, cooldownUntilIso: null };
  const pct5h = Math.min(100, Math.round(((win5h.runsInWindow || 0) / Math.max(1, win5h.maxRunsPerWindow || 20)) * 100));
  const pctWeek = Math.min(100, Math.round(((week.runsThisWeek || 0) / Math.max(1, week.maxRunsPerWeek || 200)) * 100));

  const studioCardsHtml = studios
    .map((s) => {
      const statusBadge =
        s.overallStatus === 'passed'
          ? '<span class="badge badge-pass">ALL GATES GREEN</span>'
          : s.overallStatus === 'failed'
            ? '<span class="badge badge-fail">ATTENTION NEEDED</span>'
            : '<span class="badge badge-warn">PENDING BUILD</span>';

      // Build 20-cell M1..M20 matrix
      const cells = [];
      for (let i = 1; i <= 20; i++) {
        const found = s.milestones.items.find((m) => m.order === i) || s.milestones.items[i - 1];
        const status = found ? found.status : 'missing';
        const idLabel = found ? found.id : `M${i}`;
        const title = found ? `${idLabel}: ${found.title} (${found.status})` : `${idLabel}: Not yet defined`;
        cells.push(
          `<div class="ms-cell ms-${escHtml(status)}" title="${escHtml(title)}" data-detail="${escHtml(title)}">${escHtml(idLabel)}</div>`,
        );
      }

      const desktopImg = s.screenshots.desktop;
      const preset2Img = s.screenshots.preset2;
      const mobileImg = s.screenshots.mobile;

      const shotsJson = JSON.stringify({
        desktop: desktopImg,
        preset2: preset2Img,
        mobile: mobileImg,
      }).replace(/</g, '\\u003c');

      const previewMarkup = desktopImg
        ? `<div class="shot-stage" data-studio="${escHtml(s.id)}">
             <img class="shot-img" src="${desktopImg}" alt="${escHtml(s.name)} desktop screenshot" data-zoom="1" />
             <div class="shot-tabs">
               <button class="shot-tab active" data-view="desktop">Desktop 1440×900</button>
               ${preset2Img ? `<button class="shot-tab" data-view="preset2">Preset #2 (${escHtml(s.qa?.desktop?.interactions?.preset2Selected || 'Switch')})</button>` : ''}
               ${mobileImg ? `<button class="shot-tab" data-view="mobile">Mobile 390×844</button>` : ''}
             </div>
             <script type="application/json" class="shot-data">${shotsJson}</script>
           </div>`
        : `<div class="shot-empty">
             <div class="shot-empty-icon">◇</div>
             <div>Awaiting Playwright Visual QA capture</div>
             <div class="muted small">${escHtml(s.distHtml)}</div>
           </div>`;

      const gates = s.qa?.gates || {};
      const gateChips = [
        ['Bundle', s.build?.status === 'passed' || s.build?.status === 'prebuilt'],
        ['Tests', s.tests?.status === 'passed'],
        ['0 Errors', gates.zeroPageErrors && gates.zeroConsoleErrors],
        ['100% Offline', gates.zeroExternalRequests],
        ['Canvas Pixels', gates.canvasNonTrivialPixels],
        ['Preset Click', gates.postInteractionHealthy],
        ['Mobile', gates.mobileRendersCleanly],
      ]
        .map(([label, ok]) => {
          const cls = s.qa ? (ok ? 'chip-ok' : 'chip-bad') : 'chip-muted';
          return `<span class="gate-chip ${cls}">${ok ? '✓' : '·'} ${escHtml(label)}</span>`;
        })
        .join('');

      const fpsVal = s.qa?.desktop?.framePacing?.fps != null ? `${s.qa.desktop.framePacing.fps} fps` : '—';
      const lumaStd = s.qa?.desktop?.canvasPixelStats?.lumaStddev != null ? s.qa.desktop.canvasPixelStats.lumaStddev : '—';
      const uniqueColors = s.qa?.desktop?.canvasPixelStats?.uniqueQuantizedColors ?? '—';
      const testLabel = s.tests?.total > 0 ? `${s.tests.passed}/${s.tests.total} pass` : s.tests?.status || '—';

      return `<article class="studio-card" style="--accent:${escHtml(s.accentColor)}">
        <header class="studio-header">
          <div>
            <div class="studio-domain">${escHtml(s.domain)}</div>
            <h2>${escHtml(s.name)}</h2>
            <p class="studio-sub">${escHtml(s.subtitle)}</p>
          </div>
          ${statusBadge}
        </header>

        ${previewMarkup}

        <div class="metrics-grid">
          <div class="metric-box">
            <span class="metric-label">Unit Tests</span>
            <span class="metric-val">${escHtml(testLabel)}</span>
            <span class="metric-sub">${s.tests?.durationMs ? `${s.tests.durationMs}ms` : 'node --test'}</span>
          </div>
          <div class="metric-box">
            <span class="metric-label">Offline Bundle</span>
            <span class="metric-val">${escHtml(fmtBytes(s.bundleSizeBytes))}</span>
            <span class="metric-sub">${s.qa ? `${s.qa.errors?.externalRequests?.length ?? 0} ext reqs` : 'self-contained'}</span>
          </div>
          <div class="metric-box">
            <span class="metric-label">Live Frame Rate</span>
            <span class="metric-val">${escHtml(fpsVal)}</span>
            <span class="metric-sub">σ=${escHtml(lumaStd)} · ${escHtml(uniqueColors)} cols</span>
          </div>
          <div class="metric-box">
            <span class="metric-label">Milestones</span>
            <span class="metric-val">${s.milestones.done} / ${Math.max(s.milestones.total, 20)}</span>
            <span class="metric-sub">${s.milestones.percentComplete}% complete</span>
          </div>
        </div>

        <div class="gates-row">${gateChips}</div>

        <section class="milestones-block">
          <div class="ms-header">
            <span>Roadmap M1–M20</span>
            <span class="ms-hover-label" data-ms-readout="${escHtml(s.id)}">${
              s.milestones.nextMilestone
                ? `Next: ${escHtml(s.milestones.nextMilestone.id)} — ${escHtml(s.milestones.nextMilestone.title)}`
                : s.milestones.done > 0
                  ? 'All milestones completed'
                  : 'Waiting for MILESTONES.json'
            }</span>
          </div>
          <div class="ms-grid" data-ms-grid="${escHtml(s.id)}">${cells.join('')}</div>
        </section>
      </article>`;
    })
    .join('\n');

  const dispatchRows = (state?.dispatchQueue || [])
    .slice(0, 9)
    .map(
      (item, idx) => `<tr>
        <td class="mono">${idx === 0 ? '<span class="next-pill">NEXT</span>' : `#${idx + 1}`}</td>
        <td><strong>${escHtml(item.studioName)}</strong></td>
        <td class="mono">${escHtml(item.milestoneId)}</td>
        <td>${escHtml(item.title)}</td>
        <td><span class="phase-tag">${escHtml(item.phase)}</span></td>
        <td><span class="status-dot status-${escHtml(item.status)}"></span>${escHtml(item.status)}</td>
      </tr>`,
    )
    .join('');

  const telemetryRows = [...telemetry]
    .reverse()
    .slice(0, 10)
    .map(
      (t) => `<tr>
        <td class="mono">${escHtml(fmtTime(t.timestamp))}</td>
        <td><span class="mode-tag">${escHtml(t.mode)}</span></td>
        <td class="mono">${t.studiosGreen}/${t.studiosPresent || 3}</td>
        <td class="mono">${t.milestonesDone}/${t.milestonesTotal}</td>
        <td class="mono">${(Number(t.durationMs || 0) / 1000).toFixed(2)}s</td>
        <td class="mono">${t.rolling5hRuns ?? '—'} / ${t.weeklyRuns ?? '—'}</td>
      </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Mission Control — Antigravity Simulation Studios</title>
<style>
  :root {
    --bg: #060913;
    --bg-card: rgba(13, 19, 34, 0.86);
    --bg-elev: rgba(20, 29, 49, 0.82);
    --border: rgba(148, 163, 184, 0.14);
    --border-hi: rgba(148, 163, 184, 0.28);
    --text: #e2e8f0;
    --muted: #94a3b8;
    --dim: #64748b;
    --green: #34d399;
    --amber: #fbbf24;
    --red: #f43f5e;
    --cyan: #38bdf8;
    --violet: #a78bfa;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    min-height: 100vh;
    background-image:
      radial-gradient(circle at 15% 0%, rgba(56, 189, 248, 0.12), transparent 42%),
      radial-gradient(circle at 85% 5%, rgba(167, 139, 250, 0.10), transparent 40%),
      linear-gradient(rgba(148, 163, 184, 0.03) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.03) 1px, transparent 1px);
    background-size: 100% 100%, 100% 100%, 36px 36px, 36px 36px;
  }
  .shell {
    max-width: 1460px;
    margin: 0 auto;
    padding: 26px 24px 56px;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 20px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 22px;
  }
  .brand-kicker {
    font-family: var(--mono);
    font-size: 11px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--cyan);
    margin-bottom: 6px;
  }
  h1 {
    margin: 0;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .topbar-meta {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .timestamp {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--muted);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .badge-pass { background: rgba(52, 211, 153, 0.13); color: var(--green); border-color: rgba(52, 211, 153, 0.35); }
  .badge-warn { background: rgba(251, 191, 36, 0.13); color: var(--amber); border-color: rgba(251, 191, 36, 0.35); }
  .badge-fail { background: rgba(244, 63, 94, 0.14); color: var(--red); border-color: rgba(244, 63, 94, 0.38); }

  .kpi-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: 14px;
    margin-bottom: 24px;
  }
  .kpi-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 15px 18px;
    backdrop-filter: blur(10px);
  }
  .kpi-label {
    font-family: var(--mono);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .kpi-value {
    font-family: var(--mono);
    font-size: 25px;
    font-weight: 700;
    margin: 6px 0 3px;
    font-variant-numeric: tabular-nums;
  }
  .kpi-sub {
    font-size: 12px;
    color: var(--dim);
  }

  .studios-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
    gap: 18px;
    margin-bottom: 24px;
  }
  .studio-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-top: 2px solid var(--accent, var(--cyan));
    border-radius: 16px;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
  }
  .studio-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }
  .studio-domain {
    font-family: var(--mono);
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--accent, var(--cyan));
  }
  .studio-card h2 {
    margin: 3px 0 4px;
    font-size: 19px;
    letter-spacing: -0.01em;
  }
  .studio-sub {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.4;
  }

  .shot-stage {
    position: relative;
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid var(--border);
    background: #02040a;
  }
  .shot-img {
    width: 100%;
    aspect-ratio: 16 / 10;
    object-fit: cover;
    display: block;
    cursor: zoom-in;
    background: #02040a;
  }
  .shot-tabs {
    display: flex;
    gap: 6px;
    padding: 8px;
    background: rgba(6, 9, 19, 0.9);
    border-top: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .shot-tab {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
    padding: 4px 9px;
    border-radius: 7px;
    cursor: pointer;
    transition: all 0.15s ease;
  }
  .shot-tab:hover { border-color: var(--border-hi); color: var(--text); }
  .shot-tab.active {
    background: rgba(56, 189, 248, 0.14);
    border-color: var(--accent, var(--cyan));
    color: var(--text);
  }
  .shot-empty {
    aspect-ratio: 16 / 10;
    border-radius: 12px;
    border: 1px dashed var(--border-hi);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--muted);
    background: rgba(6, 9, 19, 0.55);
    text-align: center;
    padding: 16px;
  }
  .shot-empty-icon { font-size: 26px; color: var(--dim); }

  .metrics-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px;
  }
  .metric-box {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .metric-label { font-size: 11px; color: var(--muted); font-family: var(--mono); text-transform: uppercase; letter-spacing: 0.05em; }
  .metric-val { font-size: 15px; font-weight: 700; font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .metric-sub { font-size: 11px; color: var(--dim); font-family: var(--mono); }

  .gates-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .gate-chip {
    font-family: var(--mono);
    font-size: 10.5px;
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
  }
  .chip-ok { background: rgba(52, 211, 153, 0.11); color: var(--green); border-color: rgba(52, 211, 153, 0.3); }
  .chip-bad { background: rgba(244, 63, 94, 0.13); color: var(--red); border-color: rgba(244, 63, 94, 0.35); }
  .chip-muted { background: rgba(148, 163, 184, 0.08); color: var(--dim); }

  .milestones-block {
    background: rgba(6, 9, 19, 0.55);
    border: 1px solid var(--border);
    border-radius: 11px;
    padding: 11px 12px;
  }
  .ms-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    font-family: var(--mono);
    font-size: 11px;
    margin-bottom: 8px;
  }
  .ms-hover-label {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 70%;
  }
  .ms-grid {
    display: grid;
    grid-template-columns: repeat(10, minmax(0, 1fr));
    gap: 5px;
  }
  .ms-cell {
    font-family: var(--mono);
    font-size: 10px;
    text-align: center;
    padding: 5px 2px;
    border-radius: 5px;
    border: 1px solid var(--border);
    cursor: default;
    user-select: none;
  }
  .ms-done { background: rgba(52, 211, 153, 0.22); border-color: rgba(52, 211, 153, 0.5); color: #a7f3d0; font-weight: 700; }
  .ms-in_progress { background: rgba(56, 189, 248, 0.22); border-color: rgba(56, 189, 248, 0.55); color: #bae6fd; font-weight: 700; }
  .ms-queued { background: rgba(148, 163, 184, 0.07); color: var(--muted); }
  .ms-missing { background: rgba(15, 23, 42, 0.5); color: var(--dim); opacity: 0.55; }

  .lower-grid {
    display: grid;
    grid-template-columns: 1.35fr 1fr;
    gap: 18px;
    margin-bottom: 20px;
  }
  @media (max-width: 1024px) {
    .lower-grid { grid-template-columns: 1fr; }
    .studios-grid { grid-template-columns: 1fr; }
  }
  .panel {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 18px;
  }
  .panel h3 {
    margin: 0 0 12px;
    font-size: 15px;
    letter-spacing: 0.01em;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .gauge-block { margin-bottom: 14px; }
  .gauge-head {
    display: flex;
    justify-content: space-between;
    font-family: var(--mono);
    font-size: 11.5px;
    margin-bottom: 5px;
  }
  .gauge-track {
    height: 8px;
    border-radius: 999px;
    background: rgba(148, 163, 184, 0.14);
    overflow: hidden;
  }
  .gauge-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--cyan), var(--violet));
  }
  .boundary-note {
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid var(--border);
    border-left: 3px solid var(--amber);
    border-radius: 8px;
    padding: 10px 12px;
    margin-top: 12px;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  th {
    text-align: left;
    font-family: var(--mono);
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--dim);
    padding: 8px 8px;
    border-bottom: 1px solid var(--border);
  }
  td {
    padding: 8px 8px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.08);
    vertical-align: middle;
  }
  .mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .small { font-size: 11px; }
  .muted { color: var(--muted); }
  .next-pill {
    background: rgba(56, 189, 248, 0.18);
    color: var(--cyan);
    border: 1px solid rgba(56, 189, 248, 0.4);
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 10px;
    font-weight: 700;
  }
  .phase-tag, .mode-tag {
    font-family: var(--mono);
    font-size: 10.5px;
    background: rgba(148, 163, 184, 0.12);
    padding: 2px 7px;
    border-radius: 5px;
  }
  .status-dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-right: 6px;
  }
  .status-queued { background: var(--dim); }
  .status-in_progress { background: var(--cyan); }
  .status-done { background: var(--green); }

  .telemetry-svg {
    width: 100%;
    height: auto;
    display: block;
    margin-bottom: 14px;
  }

  .lightbox {
    position: fixed;
    inset: 0;
    background: rgba(2, 4, 10, 0.9);
    display: none;
    align-items: center;
    justify-content: center;
    padding: 24px;
    z-index: 9999;
    cursor: zoom-out;
  }
  .lightbox.open { display: flex; }
  .lightbox img {
    max-width: 96vw;
    max-height: 92vh;
    border-radius: 10px;
    border: 1px solid var(--border-hi);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  }
</style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div>
        <div class="brand-kicker">Antigravity Autonomous Orchestrator · Mission Control</div>
        <h1>Simulation Studios Operations Console</h1>
      </div>
      <div class="topbar-meta">
        <span class="badge ${fleetStatusClass}">${escHtml(fleetStatusText)}</span>
        <span class="timestamp">Generated ${escHtml(fmtTime(generatedAt))}</span>
      </div>
    </header>

    <section class="kpi-strip">
      <div class="kpi-card">
        <div class="kpi-label">Studios Green</div>
        <div class="kpi-value">${fleet.greenStudios} / ${fleet.totalStudios}</div>
        <div class="kpi-sub">Tests + Build + Headless QA</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Physics Unit Tests</div>
        <div class="kpi-value">${fleet.testsPassed} / ${fleet.testsTotal}</div>
        <div class="kpi-sub">node --test deterministic suite</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Visual QA Integrity</div>
        <div class="kpi-value">${qaReport ? `${qaReport.summary?.passed ?? 0}/${qaReport.summary?.total ?? 0}` : '0/3'}</div>
        <div class="kpi-sub">${fleet.totalExternalRequests} external reqs · ${fleet.totalRuntimeErrors} JS errors</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Fleet Milestones</div>
        <div class="kpi-value">${fleet.milestonesDone} / ${fleet.milestonesTotal}</div>
        <div class="kpi-sub">${fleet.milestonesPercent}% across M1–M20 × 3</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Scheduler State</div>
        <div class="kpi-value" style="font-size:19px">${escHtml(state?.mode || 'READY')}</div>
        <div class="kpi-sub">5h window: ${win5h.runsInWindow}/${win5h.maxRunsPerWindow} · failures: ${backoff.consecutiveFailures}</div>
      </div>
    </section>

    <section class="studios-grid">
      ${studioCardsHtml}
    </section>

    <section class="lower-grid">
      <div class="panel">
        <h3>
          <span>Autonomous Next-Milestone Dispatch Queue</span>
          <span class="muted mono small">${(state?.dispatchQueue || []).length} queued</span>
        </h3>
        ${
          dispatchRows
            ? `<table>
                <thead><tr><th>Order</th><th>Studio</th><th>ID</th><th>Milestone</th><th>Phase</th><th>Status</th></tr></thead>
                <tbody>${dispatchRows}</tbody>
              </table>`
            : `<p class="muted">No unfinished milestones queued yet — populate studio MILESTONES.json files and run <code>scheduler.mjs --once</code>.</p>`
        }
      </div>

      <div class="panel">
        <h3>
          <span>Quota &amp; Backoff State Machine</span>
          <span class="mode-tag">${escHtml(state?.mode || 'READY')}</span>
        </h3>
        <div class="gauge-block">
          <div class="gauge-head">
            <span>5-Hour Rolling Window</span>
            <span>${win5h.runsInWindow} / ${win5h.maxRunsPerWindow} runs (${pct5h}%)</span>
          </div>
          <div class="gauge-track"><div class="gauge-fill" style="width:${pct5h}%"></div></div>
          <div class="muted small mono" style="margin-top:4px">Resets: ${escHtml(fmtTime(win5h.nextResetIso))}</div>
        </div>
        <div class="gauge-block">
          <div class="gauge-head">
            <span>Weekly Budget Counter</span>
            <span>${week.runsThisWeek} / ${week.maxRunsPerWeek} runs (${pctWeek}%)</span>
          </div>
          <div class="gauge-track"><div class="gauge-fill" style="width:${pctWeek}%"></div></div>
          <div class="muted small mono" style="margin-top:4px">Resets: ${escHtml(fmtTime(week.nextResetIso))}</div>
        </div>
        <div class="metrics-grid">
          <div class="metric-box">
            <span class="metric-label">Consecutive Fails</span>
            <span class="metric-val">${backoff.consecutiveFailures ?? 0}</span>
            <span class="metric-sub">backoff ${backoff.currentDelaySec ?? 0}s</span>
          </div>
          <div class="metric-box">
            <span class="metric-label">Cooldown Until</span>
            <span class="metric-val" style="font-size:12px">${escHtml(backoff.cooldownUntilIso ? fmtTime(backoff.cooldownUntilIso) : 'None')}</span>
            <span class="metric-sub">${escHtml(state?.lastRun?.gitCheckpoint?.sha ? `last git ${state.lastRun.gitCheckpoint.sha}` : 'no checkpoint yet')}</span>
          </div>
        </div>
        <div class="boundary-note">
          <strong>Platform Boundary:</strong> Local VM scripts autonomously run tests, builds, Playwright QA, telemetry, and local git checkpoints, but cannot query Antigravity's private 5h/weekly quota API or wake a paused chat. Multi-day LLM continuation uses native <code>/goal</code> or <code>/teamwork</code> reading <code>scheduler_state.json</code>.
        </div>
      </div>
    </section>

    <section class="panel">
      <h3>
        <span>Telemetry Timeline &amp; Recent Cycles</span>
        <span class="muted mono small">${telemetry.length} recorded run(s)</span>
      </h3>
      ${renderTelemetrySvg(telemetry)}
      ${
        telemetryRows
          ? `<table>
              <thead><tr><th>Timestamp</th><th>Mode</th><th>Studios Green</th><th>Milestones</th><th>Duration</th><th>5h / Week Runs</th></tr></thead>
              <tbody>${telemetryRows}</tbody>
            </table>`
          : ''
      }
    </section>
  </div>

  <div class="lightbox" id="lightbox" role="dialog" aria-label="Screenshot Zoom">
    <img id="lightbox-img" src="" alt="Expanded Studio Screenshot" />
  </div>

  <script>
    (function () {
      document.querySelectorAll('.shot-stage').forEach(function (stage) {
        var img = stage.querySelector('.shot-img');
        var dataEl = stage.querySelector('.shot-data');
        if (!img || !dataEl) return;
        var shots = JSON.parse(dataEl.textContent || '{}');
        stage.querySelectorAll('.shot-tab').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var key = btn.getAttribute('data-view');
            if (!shots[key]) return;
            img.src = shots[key];
            stage.querySelectorAll('.shot-tab').forEach(function (b) { b.classList.remove('active'); });
            btn.classList.add('active');
          });
        });
      });

      document.querySelectorAll('.ms-grid').forEach(function (grid) {
        var studioId = grid.getAttribute('data-ms-grid');
        var readout = document.querySelector('[data-ms-readout="' + studioId + '"]');
        if (!readout) return;
        grid.querySelectorAll('.ms-cell').forEach(function (cell) {
          cell.addEventListener('mouseenter', function () {
            var d = cell.getAttribute('data-detail');
            if (d) readout.textContent = d;
          });
        });
      });

      var lightbox = document.getElementById('lightbox');
      var lightboxImg = document.getElementById('lightbox-img');
      document.querySelectorAll('img[data-zoom="1"]').forEach(function (img) {
        img.addEventListener('click', function () {
          lightboxImg.src = img.src;
          lightbox.classList.add('open');
        });
      });
      lightbox.addEventListener('click', function () {
        lightbox.classList.remove('open');
      });
    })();
  </script>
</body>
</html>
`;
}

function main() {
  const argv = process.argv.slice(2);
  let registryPath = DEFAULT_REGISTRY;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--registry' && argv[i + 1]) registryPath = argv[++i];
  }

  const registry = readJsonSafe(registryPath);
  if (!registry) {
    console.error(`[build_dashboard] Cannot read registry at ${registryPath}`);
    process.exit(2);
  }

  const orch = registry.orchestrator;
  const expectedMilestones = registry.defaults?.totalExpectedMilestonesPerStudio ?? 20;
  const qaReport = readJsonSafe(orch.qaReportFile, null);
  const state = readJsonSafe(orch.schedulerStateFile, null);
  const telemetry = readJsonlSafe(orch.telemetryFile, 40);

  let greenStudios = 0;
  let failedStudios = 0;
  let testsPassed = 0;
  let testsTotal = 0;
  let milestonesDone = 0;
  let milestonesTotal = 0;
  let totalExternalRequests = 0;
  let totalRuntimeErrors = 0;

  const studios = (registry.studios || []).map((studio) => {
    const qaEntry = qaReport?.studios?.find((q) => q.id === studio.id) || null;
    const stateEntry = state?.lastRun?.studios?.find((s) => s.id === studio.id) || null;
    const milestones = loadStudioMilestones(studio.milestonesFile, expectedMilestones);

    const bundleSizeBytes = fs.existsSync(studio.distHtml)
      ? fs.statSync(studio.distHtml).size
      : qaEntry?.bundleSizeBytes || stateEntry?.build?.bundleSizeBytes || 0;

    const shotsDir = orch.screenshotsDir;
    const desktopPath = qaEntry?.screenshots?.desktop || path.join(shotsDir, `${studio.id}-desktop.png`);
    const preset2Path = qaEntry?.screenshots?.preset2 || path.join(shotsDir, `${studio.id}-preset2.png`);
    const mobilePath = qaEntry?.screenshots?.mobile || path.join(shotsDir, `${studio.id}-mobile.png`);

    const tests = stateEntry?.tests || { status: 'pending', passed: 0, failed: 0, total: 0, durationMs: 0 };
    const build = stateEntry?.build || {
      status: bundleSizeBytes > 0 ? 'prebuilt' : 'missing',
      bundleSizeBytes,
      durationMs: 0,
    };

    const hasFail =
      tests.status === 'failed' ||
      build.status === 'failed' ||
      (qaEntry && qaEntry.status === 'failed');
    const isPass =
      tests.status === 'passed' &&
      (build.status === 'passed' || build.status === 'prebuilt') &&
      qaEntry?.status === 'passed';

    if (isPass) greenStudios++;
    if (hasFail) failedStudios++;

    testsPassed += tests.passed || 0;
    testsTotal += tests.total || 0;
    milestonesDone += milestones.done;
    milestonesTotal += Math.max(milestones.total, expectedMilestones);
    if (qaEntry?.errors) {
      totalExternalRequests += qaEntry.errors.externalRequests?.length || 0;
      totalRuntimeErrors += (qaEntry.errors.pageErrors?.length || 0) + (qaEntry.errors.consoleErrors?.length || 0);
    }

    return {
      ...studio,
      bundleSizeBytes,
      tests,
      build,
      qa: qaEntry,
      milestones,
      overallStatus: hasFail ? 'failed' : isPass ? 'passed' : 'pending',
      screenshots: {
        desktop: imageToDataUri(desktopPath),
        preset2: imageToDataUri(preset2Path),
        mobile: imageToDataUri(mobilePath),
      },
    };
  });

  const payload = {
    generatedAt: new Date().toISOString(),
    studios,
    state,
    qaReport,
    telemetry,
    fleet: {
      totalStudios: studios.length,
      greenStudios,
      failedStudios,
      testsPassed,
      testsTotal,
      milestonesDone,
      milestonesTotal,
      milestonesPercent: milestonesTotal > 0 ? Math.round((milestonesDone / milestonesTotal) * 1000) / 10 : 0,
      totalExternalRequests,
      totalRuntimeErrors,
    },
  };

  const outFile = orch.dashboardHtml;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const html = buildHtml(payload);
  fs.writeFileSync(outFile, html, 'utf8');
  console.log(
    `[build_dashboard] Wrote ${outFile} (${fmtBytes(Buffer.byteLength(html, 'utf8'))}) — ${greenStudios}/${studios.length} green, ${milestonesDone}/${milestonesTotal} milestones`,
  );
}

main();
