/**
 * LightCone Cloud — Interactive Application Controller
 */

import { INTERACTION_TOOLS } from './constants.js';
import { CLOUD_REGIONS, REGION_MAP } from './world-network.js';
import { computeCableOneWayMs, solveGlobalSpacetime } from './relativity-solver.js';
import {
  DEFAULT_BUSINESS_PROFILE,
  evaluateTopologyFinOps,
  formatUsdCompact,
  optimizeGlobalTopology,
} from './finops.js';
import { getPresetById, PRESETS } from './presets.js';
import { MISSIONS } from './challenges.js';
import { OpticalSonarSynth } from './sonification.js';
import {
  exportTopologyJson,
  generateArchitectureSvgPoster,
  generateSpannerCockroachSql,
  generateTerraformHcl,
  parseTopologyJson,
} from './export-io.js';
import { LightConeGlobeRenderer } from './renderer.js';

function initLightConeApp() {
  const canvas = document.getElementById('stage');
  const minkowskiCanvas = document.getElementById('minkowski-canvas');
  if (!canvas) return;

  const renderer = new LightConeGlobeRenderer(canvas, minkowskiCanvas);
  const sonar = new OpticalSonarSynth();

  const initialPreset = PRESETS[0];
  const state = {
    presetId: initialPreset.id,
    activeRegionIds: [...initialPreset.activeRegionIds],
    leaderRegionId: initialPreset.leaderRegionId,
    consensusModeId: initialPreset.consensusModeId,
    mediumId: initialPreset.mediumId,
    transportId: initialPreset.transportId,
    clockUncertaintyEpsilonMs: initialPreset.clockUncertaintyEpsilonMs,
    severedCableIds: new Set(initialPreset.severedCableIds),
    leoFallbackEnabled: initialPreset.leoFallbackEnabled,
    monthlyGmvUsd: DEFAULT_BUSINESS_PROFILE.monthlyGmvUsd,
    tool: INTERACTION_TOOLS.ORBIT_PROBE,
    cameraLon: initialPreset.cameraLon,
    cameraLat: initialPreset.cameraLat,
    cameraZoom: 1.0,
    autoRotate: true,
    showMinkowski: true,
    hoveredRegionId: null,
    hoveredCableId: null,
    pulseStartTimeSec: 0,
    exportTab: 'terraform',
  };

  let spacetime = null;
  let finops = null;

  // Build preset buttons
  const presetStrip = document.getElementById('preset-pills');
  PRESETS.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'preset-pill';
    btn.dataset.preset = p.id;
    btn.textContent = p.shortName;
    btn.title = p.description;
    btn.addEventListener('click', () => applyPreset(p.id));
    presetStrip.appendChild(btn);
  });

  // Build region chips
  const regionChipsEl = document.getElementById('region-chips');
  CLOUD_REGIONS.forEach((reg) => {
    const btn = document.createElement('button');
    btn.className = 'region-chip';
    btn.dataset.region = reg.id;
    btn.textContent = reg.code;
    btn.title = `${reg.city} (${reg.code}) — Click to toggle replica, Shift+Click to crown Leader`;
    btn.addEventListener('click', (ev) => {
      if (ev.shiftKey) {
        if (!state.activeRegionIds.includes(reg.id)) {
          state.activeRegionIds.push(reg.id);
        }
        state.leaderRegionId = reg.id;
      } else {
        toggleRegion(reg.id);
      }
      recomputeAndSyncUI(true);
    });
    regionChipsEl.appendChild(btn);
  });

  const chkAutoRotate = document.getElementById('chk-autorotate');
  if (chkAutoRotate) chkAutoRotate.checked = state.autoRotate;

  function applyPreset(presetId) {
    const p = getPresetById(presetId);
    state.presetId = p.id;
    state.activeRegionIds = [...p.activeRegionIds];
    state.leaderRegionId = p.leaderRegionId;
    state.consensusModeId = p.consensusModeId;
    state.mediumId = p.mediumId;
    state.transportId = p.transportId;
    state.clockUncertaintyEpsilonMs = p.clockUncertaintyEpsilonMs;
    state.severedCableIds = new Set(p.severedCableIds);
    state.leoFallbackEnabled = p.leoFallbackEnabled;
    state.cameraLon = p.cameraLon;
    state.cameraLat = p.cameraLat;
    recomputeAndSyncUI(true);
  }

  function toggleRegion(regionId) {
    const idx = state.activeRegionIds.indexOf(regionId);
    if (idx >= 0) {
      if (state.activeRegionIds.length <= 1) return; // keep at least 1 node active
      state.activeRegionIds.splice(idx, 1);
      if (state.leaderRegionId === regionId) {
        state.leaderRegionId = state.activeRegionIds[0];
      }
    } else {
      state.activeRegionIds.push(regionId);
    }
  }

  function firePulse() {
    state.pulseStartTimeSec = performance.now() / 1000;
    if (spacetime) sonar.playQuorumWavefront(spacetime);
  }

  function recomputeAndSyncUI(triggerPulse = false) {
    spacetime = solveGlobalSpacetime({
      activeRegionIds: state.activeRegionIds,
      leaderRegionId: state.leaderRegionId,
      consensusModeId: state.consensusModeId,
      mediumId: state.mediumId,
      transportId: state.transportId,
      clockUncertaintyEpsilonMs: state.clockUncertaintyEpsilonMs,
      severedCableIds: state.severedCableIds,
      leoFallbackEnabled: state.leoFallbackEnabled,
    });

    finops = evaluateTopologyFinOps(spacetime, {
      monthlyGmvUsd: state.monthlyGmvUsd,
    });

    if (triggerPulse) firePulse();

    // Sync controls
    document.querySelectorAll('.preset-pill').forEach((el) => {
      el.classList.toggle('active', el.dataset.preset === state.presetId);
    });

    document.getElementById('select-consensus').value = state.consensusModeId;
    document.getElementById('select-medium').value = state.mediumId;
    document.getElementById('select-transport').value = state.transportId;
    document.getElementById('slider-epsilon').value = String(state.clockUncertaintyEpsilonMs);
    document.getElementById('val-epsilon').textContent = `±${state.clockUncertaintyEpsilonMs.toFixed(1)} ms`;
    document.getElementById('chk-leo-fallback').checked = state.leoFallbackEnabled;
    document.getElementById('sever-count-badge').textContent = `${state.severedCableIds.size} Cut`;
    document.getElementById('active-node-count').textContent = `${spacetime.activeRegionIds.length}/${CLOUD_REGIONS.length}`;
    document.getElementById('brand-sub-text').textContent = `${spacetime.medium.shortLabel} · ${spacetime.consensusMode.shortLabel}`;

    // Region chips
    document.querySelectorAll('.region-chip').forEach((chip) => {
      const id = chip.dataset.region;
      const isAct = spacetime.activeRegionIds.includes(id);
      const isLead = id === spacetime.leaderRegionId;
      chip.classList.toggle('active', isAct);
      chip.classList.toggle('leader', isLead);
      chip.textContent = isLead ? `★ ${id}` : id;
    });

    // Top KPIs
    const kpiCommit = document.getElementById('kpi-commit');
    if (spacetime.hasQuorum && Number.isFinite(spacetime.coordinatorCommitMs)) {
      kpiCommit.textContent = `${spacetime.coordinatorCommitMs.toFixed(1)} ms`;
      kpiCommit.className = `kpi-value ${spacetime.coordinatorCommitMs < 130 ? 'good' : 'warn'}`;
    } else {
      kpiCommit.textContent = 'QUORUM LOST';
      kpiCommit.className = 'kpi-value bad';
    }

    const kpiRead = document.getElementById('kpi-read-p95');
    if (Number.isFinite(spacetime.readStats.p95Ms)) {
      kpiRead.textContent = `${spacetime.readStats.p95Ms.toFixed(1)} ms`;
      kpiRead.className = `kpi-value ${spacetime.readStats.p95Ms <= 85 ? 'cyan' : 'warn'}`;
    } else {
      kpiRead.textContent = 'PARTITION';
      kpiRead.className = 'kpi-value bad';
    }

    const kpiAnomaly = document.getElementById('kpi-anomaly');
    kpiAnomaly.textContent =
      spacetime.causalAnomalyWindowMs === 0
        ? '0.0 ms (Strict)'
        : `${spacetime.causalAnomalyWindowMs.toFixed(1)} ms`;
    kpiAnomaly.className = `kpi-value ${spacetime.causalAnomalyWindowMs === 0 ? 'good' : 'warn'}`;

    const kpiRoi = document.getElementById('kpi-roi');
    const roiSign = finops.netAnnualRoiUsd >= 0 ? '+' : '';
    kpiRoi.textContent = `${roiSign}${formatUsdCompact(finops.netAnnualRoiUsd)}/yr`;
    kpiRoi.className = `kpi-value ${finops.netAnnualRoiUsd >= 0 ? 'good' : 'bad'}`;

    // Right dock wavefronts
    const qBadge = document.getElementById('quorum-ratio-badge');
    qBadge.textContent = spacetime.hasQuorum
      ? `${spacetime.requiredAcks}/${spacetime.totalReplicas} Quorum`
      : `BROKEN (${spacetime.reachableReplicaCount}/${spacetime.requiredAcks})`;
    qBadge.style.color = spacetime.hasQuorum ? '#10b981' : '#f43f5e';

    const wfList = document.getElementById('wavefront-list');
    wfList.innerHTML = '';
    spacetime.replicaWavefronts.forEach((wf, idx) => {
      const inQ = idx < spacetime.requiredAcks && wf.reachable;
      const row = document.createElement('div');
      row.className = `wf-item ${wf.isLeader ? 'leader' : inQ ? 'quorum' : ''}`;
      const rttTxt = wf.reachable ? `${wf.ackReturnMs.toFixed(1)} ms` : 'CUT';
      const roleTag = wf.isLeader ? '★ LDR' : inQ ? '✓ QRM' : 'ASYNC';
      row.innerHTML = `
        <span style="color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${wf.city}</span>
        <span style="color:${wf.isLeader ? '#facc15' : inQ ? '#10b981' : '#64748b'};font-size:10px;">${roleTag}${wf.usesLeo ? '·LEO' : ''}</span>
        <span style="color:${wf.reachable ? '#cbd5e1' : '#f43f5e'};font-weight:700;">${rttTxt}</span>
      `;
      wfList.appendChild(row);
    });

    // FinOps boxes
    document.getElementById('fin-cloud').textContent = `$${(finops.totalMonthlyCloudUsd / 1000).toFixed(1)}k/mo`;
    document.getElementById('fin-bleed').textContent = `${formatUsdCompact(finops.monthlyLatencyBleedUsd)}/mo`;
    document.getElementById('fin-write-p95').textContent = Number.isFinite(spacetime.writeStats.p95Ms)
      ? `${spacetime.writeStats.p95Ms.toFixed(1)} ms`
      : 'TIMEOUT';
    document.getElementById('fin-carbon').textContent = `${finops.avgCarbonGPerKwh} g/kWh`;

    const slaBadge = document.getElementById('sla-badge');
    const slaOk = finops.readSlaMet && finops.writeSlaMet;
    slaBadge.textContent = slaOk ? 'SLA PASS' : 'SLA BREACH';
    slaBadge.style.color = slaOk ? '#10b981' : '#f43f5e';

    if (document.getElementById('missions-modal').classList.contains('open')) {
      renderMissionsModal();
    }
    if (document.getElementById('export-modal').classList.contains('open')) {
      refreshExportCode();
    }
  }

  // Tool mode switching
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tool = btn.dataset.tool;
      document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b === btn));
      canvas.classList.toggle('tool-sever', state.tool === INTERACTION_TOOLS.SEVER_CABLE);
    });
  });

  // Left dock controls
  document.getElementById('select-consensus').addEventListener('change', (e) => {
    state.consensusModeId = e.target.value;
    state.presetId = '';
    recomputeAndSyncUI(true);
  });
  document.getElementById('select-medium').addEventListener('change', (e) => {
    state.mediumId = e.target.value;
    state.presetId = '';
    recomputeAndSyncUI(true);
  });
  document.getElementById('select-transport').addEventListener('change', (e) => {
    state.transportId = e.target.value;
    state.presetId = '';
    recomputeAndSyncUI(true);
  });
  document.getElementById('slider-epsilon').addEventListener('input', (e) => {
    state.clockUncertaintyEpsilonMs = Number(e.target.value);
    recomputeAndSyncUI(false);
  });
  document.getElementById('chk-leo-fallback').addEventListener('change', (e) => {
    state.leoFallbackEnabled = e.target.checked;
    recomputeAndSyncUI(true);
  });
  document.getElementById('chk-autorotate').addEventListener('change', (e) => {
    state.autoRotate = e.target.checked;
  });
  document.getElementById('slider-gmv').addEventListener('input', (e) => {
    const millions = Number(e.target.value);
    state.monthlyGmvUsd = millions * 1_000_000;
    document.getElementById('val-gmv').textContent = `$${millions.toFixed(1)}M/mo`;
    recomputeAndSyncUI(false);
  });

  // Top action buttons
  document.getElementById('btn-fire-pulse').addEventListener('click', () => firePulse());
  document.getElementById('btn-auto-optimize').addEventListener('click', () => {
    // Switch to TrueTime + QUIC 0-RTT if on legacy monolith settings for true global optimization
    if (state.transportId === 'MTLS_LEGACY') state.transportId = 'QUIC_0RTT';
    if (state.activeRegionIds.length === 1 && state.consensusModeId === 'RAFT_QUORUM') {
      state.consensusModeId = 'SPANNER_TRUETIME';
    }
    const opt = optimizeGlobalTopology({
      consensusModeId: state.consensusModeId,
      mediumId: state.mediumId,
      transportId: state.transportId,
      clockUncertaintyEpsilonMs: state.clockUncertaintyEpsilonMs,
      severedCableIds: state.severedCableIds,
      leoFallbackEnabled: state.leoFallbackEnabled,
      monthlyBudgetCapUsd: 13_500,
      business: { monthlyGmvUsd: state.monthlyGmvUsd },
    });
    state.activeRegionIds = opt.activeRegionIds;
    state.leaderRegionId = opt.leaderRegionId;
    state.presetId = '';
    recomputeAndSyncUI(true);
  });

  document.getElementById('btn-audio').addEventListener('click', (e) => {
    const on = sonar.toggle();
    e.currentTarget.textContent = on ? '🔊 Sonar On' : '🔊 Sonar Off';
    e.currentTarget.classList.toggle('active', on);
  });

  // Chaos shortcuts
  document.getElementById('btn-cut-redsea').addEventListener('click', () => {
    state.severedCableIds.add('seamewe6-redsea');
    state.severedCableIds.add('peace-redsea');
    state.cameraLon = 42;
    state.cameraLat = 16;
    sonar.playCableSeverSnap();
    recomputeAndSyncUI(true);
  });
  document.getElementById('btn-cut-luzon').addEventListener('click', () => {
    state.severedCableIds.add('sjc2-luzon');
    state.severedCableIds.add('apg-scs');
    state.cameraLon = 120;
    state.cameraLat = 20;
    sonar.playCableSeverSnap();
    recomputeAndSyncUI(true);
  });
  document.getElementById('btn-cut-atlantic').addEventListener('click', () => {
    state.severedCableIds.add('marea');
    state.severedCableIds.add('dunant');
    state.severedCableIds.add('grace-hopper');
    state.cameraLon = -36;
    state.cameraLat = 42;
    sonar.playCableSeverSnap();
    recomputeAndSyncUI(true);
  });
  document.getElementById('btn-heal-cables').addEventListener('click', () => {
    state.severedCableIds.clear();
    recomputeAndSyncUI(true);
  });

  // Globe pointer interactions (drag orbit, hover probe, click actions)
  let dragging = false;
  let dragMoved = false;
  let lastX = 0;
  let lastY = 0;
  const tooltip = document.getElementById('hover-tooltip');

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    dragMoved = false;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (dragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (Math.hypot(dx, dy) > 3) dragMoved = true;
      state.cameraLon = ((state.cameraLon - dx * 0.34 + 540) % 360) - 180;
      state.cameraLat = Math.max(-72, Math.min(72, state.cameraLat + dy * 0.28));
      lastX = e.clientX;
      lastY = e.clientY;
      tooltip.style.display = 'none';
      return;
    }

    const hit = renderer.hitTest(e.clientX, e.clientY);
    state.hoveredRegionId = hit?.type === 'region' ? hit.id : null;
    state.hoveredCableId = hit?.type === 'cable' ? hit.id : null;

    if (!hit) {
      tooltip.style.display = 'none';
      return;
    }

    tooltip.style.display = 'block';
    tooltip.style.left = `${Math.min(window.innerWidth - 270, e.clientX + 14)}px`;
    tooltip.style.top = `${Math.min(window.innerHeight - 110, e.clientY + 14)}px`;

    if (hit.type === 'region') {
      const reg = hit.region;
      const isAct = spacetime.activeRegionIds.includes(reg.id);
      const isLead = reg.id === spacetime.leaderRegionId;
      const leaderRoute = spacetime.routing[spacetime.leaderRegionId]?.[reg.id];
      const rttStr = leaderRoute?.reachable ? `${leaderRoute.rttMs.toFixed(1)} ms` : 'UNREACHABLE';
      tooltip.innerHTML = `
        <div style="font-weight:700;color:#f8fafc;">${reg.city} (${reg.code})</div>
        <div style="color:#94a3b8;font-family:var(--font-mono);font-size:10.5px;margin-top:2px;">
          Status: ${isLead ? '★ Coordinator Leader' : isAct ? '✓ Voting Replica' : 'Idle Region'}<br/>
          Leader RTT: ${rttStr} (Vacuum min: ${leaderRoute?.vacuumLowerBoundRttMs.toFixed(1)} ms)<br/>
          Replica Cost: $${reg.monthlyReplicaUsd}/mo · ${reg.carbonGPerKwh} gCO₂/kWh
        </div>
      `;
    } else if (hit.type === 'cable') {
      const c = hit.cable;
      const metrics = computeCableOneWayMs(c, state.mediumId);
      const isCut = state.severedCableIds.has(c.id);
      tooltip.innerHTML = `
        <div style="font-weight:700;color:${isCut ? '#fda4af' : '#6ee7b7'};">${c.name} ${isCut ? '(SEVERED)' : ''}</div>
        <div style="color:#94a3b8;font-family:var(--font-mono);font-size:10.5px;margin-top:2px;">
          Span: ${REGION_MAP[c.from]?.city} ↔ ${REGION_MAP[c.to]?.city}<br/>
          Length: ${Math.round(metrics.physicalFiberKm).toLocaleString()} km · One-Way: ${metrics.oneWayMs.toFixed(1)} ms<br/>
          Choke Point: ${c.chokePoint} · ${c.capacityTbps} Tbps
        </div>
      `;
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    canvas.releasePointerCapture(e.pointerId);
    if (dragMoved) return;

    const hit = renderer.hitTest(e.clientX, e.clientY);
    if (!hit) return;

    if (hit.type === 'cable' && (state.tool === INTERACTION_TOOLS.SEVER_CABLE || e.altKey)) {
      if (state.severedCableIds.has(hit.id)) {
        state.severedCableIds.delete(hit.id);
      } else {
        state.severedCableIds.add(hit.id);
        sonar.playCableSeverSnap();
      }
      recomputeAndSyncUI(true);
    } else if (hit.type === 'region') {
      if (state.tool === INTERACTION_TOOLS.SET_LEADER || e.shiftKey) {
        if (!state.activeRegionIds.includes(hit.id)) state.activeRegionIds.push(hit.id);
        state.leaderRegionId = hit.id;
        recomputeAndSyncUI(true);
      } else if (state.tool === INTERACTION_TOOLS.TOGGLE_REGION) {
        toggleRegion(hit.id);
        recomputeAndSyncUI(true);
      } else {
        // Default Orbit & Probe click on active node triggers wavefront pulse; on inactive toggles replica
        if (state.activeRegionIds.includes(hit.id)) {
          firePulse();
        } else {
          toggleRegion(hit.id);
          recomputeAndSyncUI(true);
        }
      }
    } else if (hit.type === 'cable' && state.tool === INTERACTION_TOOLS.ORBIT_PROBE) {
      // Quick-toggle cable sever on direct click if user clicks a cable
      if (state.severedCableIds.has(hit.id)) {
        state.severedCableIds.delete(hit.id);
      } else {
        state.severedCableIds.add(hit.id);
        sonar.playCableSeverSnap();
      }
      recomputeAndSyncUI(true);
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.07 : 0.07;
      state.cameraZoom = Math.max(0.68, Math.min(1.65, state.cameraZoom + delta));
    },
    { passive: false }
  );

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      firePulse();
    }
  });

  // Missions Modal
  const missionsModal = document.getElementById('missions-modal');
  function renderMissionsModal() {
    const container = document.getElementById('missions-container');
    container.innerHTML = '';
    MISSIONS.forEach((m) => {
      const res = m.evaluate(spacetime, finops, state.severedCableIds);
      const card = document.createElement('div');
      card.className = `mission-card ${res.passed ? 'passed' : ''}`;
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:13px;">Mission ${m.number}: ${m.title}</strong>
          <span style="font-family:var(--font-mono);font-weight:700;color:${res.passed ? '#10b981' : '#f59e0b'};">
            ${res.passed ? '★ PASSED' : `${res.score}/100`}
          </span>
        </div>
        <div style="color:#cbd5e1;font-size:12px;">${m.goalSummary}</div>
        <div style="color:#94a3b8;font-size:11px;">Tip: ${m.hint}</div>
        <div class="mission-checks">
          ${res.checks
            .map(
              (c) =>
                `<span class="chk-pill ${c.ok ? 'ok' : 'fail'}">${c.ok ? '✓' : '×'} ${c.label} (${c.actual})</span>`
            )
            .join('')}
        </div>
        <div>
          <button class="action-btn" data-load-mission="${m.presetId}" style="margin-top:4px;height:26px;">Load Starting Scenario</button>
        </div>
      `;
      card.querySelector('[data-load-mission]').addEventListener('click', () => {
        applyPreset(m.presetId);
      });
      container.appendChild(card);
    });
  }

  document.getElementById('btn-missions').addEventListener('click', () => {
    missionsModal.classList.add('open');
    missionsModal.setAttribute('aria-hidden', 'false');
    renderMissionsModal();
  });
  document.getElementById('btn-close-missions').addEventListener('click', () => {
    missionsModal.classList.remove('open');
    missionsModal.setAttribute('aria-hidden', 'true');
  });

  // Export Modal
  const exportModal = document.getElementById('export-modal');
  function refreshExportCode() {
    const box = document.getElementById('export-code-box');
    if (state.exportTab === 'terraform') {
      box.textContent = generateTerraformHcl(spacetime, finops, state.severedCableIds);
    } else if (state.exportTab === 'sql') {
      box.textContent = generateSpannerCockroachSql(spacetime);
    } else {
      box.textContent = exportTopologyJson(state, spacetime, finops);
    }
    document.querySelectorAll('[data-exp-tab]').forEach((btn) => {
      btn.classList.toggle('emerald', btn.dataset.expTab === state.exportTab);
    });
  }

  document.getElementById('btn-export').addEventListener('click', () => {
    exportModal.classList.add('open');
    exportModal.setAttribute('aria-hidden', 'false');
    refreshExportCode();
  });
  document.getElementById('btn-close-export').addEventListener('click', () => {
    exportModal.classList.remove('open');
    exportModal.setAttribute('aria-hidden', 'true');
  });
  document.querySelectorAll('[data-exp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.exportTab = btn.dataset.expTab;
      refreshExportCode();
    });
  });

  document.getElementById('btn-copy-code').addEventListener('click', (e) => {
    const text = document.getElementById('export-code-box').textContent;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    const btn = e.currentTarget;
    const prev = btn.textContent;
    btn.textContent = '✓ Copied!';
    setTimeout(() => {
      btn.textContent = prev;
    }, 1400);
  });

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  document.getElementById('btn-download-code').addEventListener('click', () => {
    const text = document.getElementById('export-code-box').textContent;
    const extMap = {
      terraform: ['lightcone-multiregion.tf', 'text/plain'],
      sql: ['lightcone-topology.sql', 'application/sql'],
      json: ['lightcone-topology.json', 'application/json'],
    };
    const [fname, mime] = extMap[state.exportTab] || extMap.terraform;
    triggerDownload(fname, text, mime);
  });

  document.getElementById('btn-download-svg').addEventListener('click', () => {
    const svg = generateArchitectureSvgPoster(spacetime, finops, state.severedCableIds);
    triggerDownload('lightcone-cloud-blueprint.svg', svg, 'image/svg+xml');
  });

  document.getElementById('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const cfg = parseTopologyJson(txt);
      state.activeRegionIds = cfg.activeRegionIds;
      state.leaderRegionId = cfg.leaderRegionId;
      state.consensusModeId = cfg.consensusModeId;
      state.mediumId = cfg.mediumId;
      state.transportId = cfg.transportId;
      state.clockUncertaintyEpsilonMs = cfg.clockUncertaintyEpsilonMs;
      state.severedCableIds = new Set(cfg.severedCableIds);
      state.leoFallbackEnabled = cfg.leoFallbackEnabled;
      state.presetId = '';
      recomputeAndSyncUI(true);
    } catch (err) {
      console.warn('Topology JSON import rejected:', err);
    }
  });

  // Resize & 60 FPS Animation Loop
  const handleResize = () => renderer.resize();
  window.addEventListener('resize', handleResize, { passive: true });
  renderer.resize();
  recomputeAndSyncUI(true);

  let lastFrameSec = performance.now() / 1000;
  function frame(nowMs) {
    const nowSec = nowMs / 1000;
    const dt = Math.min(0.1, nowSec - lastFrameSec);
    lastFrameSec = nowSec;

    if (state.autoRotate && !dragging) {
      state.cameraLon = ((state.cameraLon + dt * 3.8 + 540) % 360) - 180;
    }

    renderer.render(state, spacetime, nowSec);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLightConeApp, { once: true });
  } else {
    initLightConeApp();
  }
}
