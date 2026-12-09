/**
 * Cascade Reactor — Interactive Application Controller
 */

import { RESILIENCE_VALVES, VALVE_BRUSHES } from './constants.js';
import {
  computeHysteresisManifold,
  createReactorSimulation,
  recalcNodeCapacity,
  serializeSimConfig,
  stepReactorPhysics,
  toggleDownstreamFault,
  triggerCacheStampede,
} from './hydro-solver.js';
import {
  autoStabilizeReactor,
  evaluateReactorFinOps,
  formatMoneyCompact,
} from './finops-roi.js';
import { getReactorPresetById, REACTOR_PRESETS } from './presets.js';
import { CHAOS_MISSIONS } from './challenges.js';
import { ReactorAudioSynth } from './sonification.js';
import {
  generateEnvoyResilienceYaml,
  generatePostmortemMarkdown,
  generateReactorSvgPoster,
  generateTypeScriptResilienceCode,
  parseDockerComposeYaml,
  SAMPLE_DOCKER_COMPOSE,
} from './compose-io.js';
import { CascadeIsometricRenderer } from './renderer.js';

function initCascadeReactorApp() {
  const canvas = document.getElementById('stage');
  const hCanvas = document.getElementById('hysteresis-canvas');
  if (!canvas) return;

  const renderer = new CascadeIsometricRenderer(canvas, hCanvas);
  const audio = new ReactorAudioSynth();

  let currentPresetId = REACTOR_PRESETS[0].id;
  let sim = null;
  let manifold = null;
  let finops = null;

  const uiState = {
    brush: VALVE_BRUSHES.INSPECT,
    selectedNodeId: null,
    hoveredNodeId: null,
    ioTab: 'envoy',
  };

  const presetStrip = document.getElementById('preset-pills');
  REACTOR_PRESETS.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'preset-pill';
    btn.dataset.preset = p.id;
    btn.textContent = p.shortName;
    btn.title = p.description;
    btn.addEventListener('click', () => loadTopology(p, p.id));
    presetStrip.appendChild(btn);
  });

  function loadTopology(topologyObj, presetId = '') {
    currentPresetId = presetId;
    sim = createReactorSimulation(topologyObj);
    // Apply any preset faultSlowdown
    topologyObj.nodes.forEach((srcN) => {
      if (srcN.faultSlowdown && sim.nodeMap[srcN.id]) {
        sim.nodeMap[srcN.id].faultSlowdown = srcN.faultSlowdown;
      }
    });

    // If preset starts trapped inside the metastable lower hysteresis branch, pre-drive spike -> 1.0x!
    if (topologyObj.preTrapMeltdown) {
      sim.loadMultiplier = 2.85;
      for (let i = 0; i < 90; i++) stepReactorPhysics(sim, 0.05);
      sim.loadMultiplier = topologyObj.initialLoadMultiplier ?? 1.0;
      for (let i = 0; i < 30; i++) stepReactorPhysics(sim, 0.05);
    } else {
      for (let i = 0; i < 28; i++) stepReactorPhysics(sim, 0.05);
    }

    uiState.selectedNodeId = sim.nodes[sim.nodes.length - 1]?.id || sim.nodes[0]?.id;
    recomputeManifoldAndControls();
  }

  function recomputeManifoldAndControls() {
    manifold = computeHysteresisManifold(serializeSimConfig(sim));
    finops = evaluateReactorFinOps(sim);

    document.querySelectorAll('.preset-pill').forEach((el) => {
      el.classList.toggle('active', el.dataset.preset === currentPresetId);
    });

    document.getElementById('slider-load').value = String(sim.loadMultiplier);
    document.getElementById('val-load').textContent = `${sim.loadMultiplier.toFixed(2)}×`;
    document.getElementById('slider-retries').value = String(sim.maxClientRetries);
    document.getElementById('val-retries').textContent = `${sim.maxClientRetries}×`;

    const gapBadge = document.getElementById('hyst-gap-badge');
    gapBadge.textContent = `Trap Gap ${manifold.maxHysteresisGapPct.toFixed(0)}%`;
    gapBadge.style.color = manifold.maxHysteresisGapPct < 12 ? '#10b981' : '#f43f5e';

    renderInspector();
    if (document.getElementById('compose-modal').classList.contains('open')) {
      refreshIoModal();
    }
  }

  function renderInspector() {
    const node = sim.nodeMap[uiState.selectedNodeId] || sim.nodes[0];
    if (!node) return;

    document.getElementById('insp-name').textContent = node.name;
    document.getElementById('insp-replicas').textContent = `×${node.replicas}`;
    document.getElementById('insp-pressure').textContent = `${node.pressureBar.toFixed(1)} bar`;
    document.getElementById('insp-pressure').style.color =
      node.pressureBar > 5.5 ? '#f43f5e' : node.pressureBar > 3.2 ? '#f59e0b' : '#10b981';

    document.getElementById('insp-stats').innerHTML =
      `Archetype: ${node.kindMeta.label}<br/>` +
      `Capacity: ${Math.round(node.nominalCapacityRps)} RPS · Queue: ${Math.round(node.queueDepth)}/${node.maxQueueDepth}<br/>` +
      `Inflow: ${Math.round(node.inflowRps)} RPS (Retry: ${Math.round(node.retryInflowRps)} RPS) · Shed: ${Math.round(node.shedRps)} RPS`;

    const vWrap = document.getElementById('insp-valves');
    vWrap.innerHTML = '';
    Object.values(RESILIENCE_VALVES).forEach((v) => {
      const btn = document.createElement('button');
      const isOn = node.valves.has(v.id);
      btn.className = `v-tog ${isOn ? 'on' : ''}`;
      btn.textContent = `${v.icon} ${v.shortLabel}`;
      btn.title = v.description;
      btn.addEventListener('click', () => {
        if (node.valves.has(v.id)) node.valves.delete(v.id);
        else {
          node.valves.add(v.id);
          if (v.id === 'JITTER_BUDGET' || v.id === 'CODEL_SHED') {
            node.retryBacklogRps *= 0.25;
          }
        }
        audio.playValveClick();
        recomputeManifoldAndControls();
      });
      vWrap.appendChild(btn);
    });
  }

  function syncLiveTelemetryHud() {
    finops = evaluateReactorFinOps(sim);
    const t = sim.telemetry;

    document.getElementById('demand-rps-label').textContent = `${t.externalDemandRps.toLocaleString()} RPS`;

    const kGood = document.getElementById('kpi-goodput');
    kGood.textContent = `${t.goodputPct.toFixed(1)}%`;
    kGood.className = `kpi-value ${t.goodputPct >= 95 ? 'good' : t.goodputPct >= 75 ? 'warn' : 'bad'}`;

    const kP99 = document.getElementById('kpi-p99');
    kP99.textContent = `${t.endToEndP99Ms} ms`;
    kP99.className = `kpi-value ${t.endToEndP99Ms < 150 ? 'cyan' : t.endToEndP99Ms < 380 ? 'warn' : 'bad'}`;

    const kRetry = document.getElementById('kpi-retry');
    kRetry.textContent = `${t.retryAmplification.toFixed(2)}×`;
    kRetry.className = `kpi-value ${t.retryAmplification <= 1.2 ? 'good' : t.retryAmplification <= 1.6 ? 'warn' : 'bad'}`;

    const kVal = document.getElementById('kpi-value');
    const sign = finops.netAnnualResilienceValueUsd >= 0 ? '+' : '';
    kVal.textContent = `${sign}${formatMoneyCompact(finops.netAnnualResilienceValueUsd)}/yr`;
    kVal.className = `kpi-value ${finops.netAnnualResilienceValueUsd >= 0 ? 'good' : 'bad'}`;

    document.getElementById('fin-infra').textContent = `$${(finops.monthlyInfraUsd / 1000).toFixed(1)}k/mo`;
    document.getElementById('fin-brute').textContent = `$${(finops.bruteForce3xMonthlyUsd / 1000).toFixed(1)}k/mo`;
    document.getElementById('fin-burn').textContent =
      finops.hourlySlaBurnUsd === 0 ? '$0/hr' : `${formatMoneyCompact(finops.hourlySlaBurnUsd)}/hr`;
    document.getElementById('fin-burn').style.color =
      finops.hourlySlaBurnUsd === 0 ? '#10b981' : '#f43f5e';
    document.getElementById('fin-inflow').textContent = `${t.effectiveTotalInflowRps.toLocaleString()} rps`;
    document.getElementById('valves-active-badge').textContent = `${t.activeValvesCount} Valves`;

    const alertEl = document.getElementById('metastable-alert');
    alertEl.style.display = t.trappedInMetastable ? 'flex' : 'none';

    const sel = sim.nodeMap[uiState.selectedNodeId];
    if (sel) {
      document.getElementById('insp-pressure').textContent = `${sel.pressureBar.toFixed(1)} bar`;
      document.getElementById('insp-stats').innerHTML =
        `Archetype: ${sel.kindMeta.label}<br/>` +
        `Capacity: ${Math.round(sel.nominalCapacityRps)} RPS · Queue: ${Math.round(sel.queueDepth)}/${sel.maxQueueDepth}<br/>` +
        `Inflow: ${Math.round(sel.inflowRps)} RPS (Retry: ${Math.round(sel.retryInflowRps)} RPS) · Shed: ${Math.round(sel.shedRps)} RPS`;
    }

    audio.updateTelemetry(t);
  }

  // Controls & Sliders
  document.getElementById('slider-load').addEventListener('input', (e) => {
    sim.loadMultiplier = Number(e.target.value);
    document.getElementById('val-load').textContent = `${sim.loadMultiplier.toFixed(2)}×`;
  });
  document.getElementById('slider-retries').addEventListener('input', (e) => {
    sim.maxClientRetries = Number(e.target.value);
    document.getElementById('val-retries').textContent = `${sim.maxClientRetries}×`;
    recomputeManifoldAndControls();
  });

  document.querySelectorAll('.brush-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.brush = btn.dataset.brush;
      document.querySelectorAll('.brush-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  document.getElementById('btn-rep-minus').addEventListener('click', () => {
    const node = sim.nodeMap[uiState.selectedNodeId];
    if (!node || node.replicas <= 1) return;
    node.replicas--;
    recalcNodeCapacity(node);
    recomputeManifoldAndControls();
  });
  document.getElementById('btn-rep-plus').addEventListener('click', () => {
    const node = sim.nodeMap[uiState.selectedNodeId];
    if (!node || node.replicas >= 24) return;
    node.replicas++;
    recalcNodeCapacity(node);
    recomputeManifoldAndControls();
  });

  const runAutoStabilize = () => {
    autoStabilizeReactor(sim);
    sim.nodes.forEach((n) => {
      sim.shockwaves.push({ nodeId: n.id, age: 0, maxAge: 1.4, color: '#10b981' });
    });
    audio.playValveClick();
    recomputeManifoldAndControls();
  };

  document.getElementById('btn-stabilize').addEventListener('click', runAutoStabilize);
  document.getElementById('btn-banner-fix').addEventListener('click', runAutoStabilize);

  document.getElementById('btn-reset').addEventListener('click', () => {
    const p = getReactorPresetById(currentPresetId || REACTOR_PRESETS[0].id);
    loadTopology(p, p.id);
  });

  document.getElementById('btn-audio').addEventListener('click', (e) => {
    const on = audio.toggle();
    e.currentTarget.textContent = on ? '🔊 Audio On' : '🔊 Audio Off';
    e.currentTarget.classList.toggle('active', on);
  });

  // Bottom Chaos Toolbar
  document.getElementById('btn-flush-cache').addEventListener('click', () => {
    triggerCacheStampede(sim);
    audio.playWaterHammer();
  });
  document.getElementById('btn-spike-3x').addEventListener('click', () => {
    sim.loadMultiplier = 2.8;
    document.getElementById('slider-load').value = '2.8';
    document.getElementById('val-load').textContent = '2.80×';
    audio.playWaterHammer();
  });
  document.getElementById('btn-drop-1x').addEventListener('click', () => {
    sim.loadMultiplier = 1.0;
    document.getElementById('slider-load').value = '1.0';
    document.getElementById('val-load').textContent = '1.00×';
  });
  document.getElementById('btn-fault-slow').addEventListener('click', () => {
    toggleDownstreamFault(sim, uiState.selectedNodeId);
    audio.playWaterHammer();
    recomputeManifoldAndControls();
  });

  // Canvas Interaction (Click Vessel to Inspect or Paint Active Resilience Valve, Drag to Pan)
  let isPanning = false;
  let moved = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    isPanning = true;
    moved = false;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (isPanning) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (Math.hypot(dx, dy) > 3) moved = true;
      if (moved) {
        renderer.panX += dx;
        renderer.panY += dy;
      }
      lastX = e.clientX;
      lastY = e.clientY;
      return;
    }
    const hit = renderer.hitTest(e.clientX, e.clientY);
    uiState.hoveredNodeId = hit ? hit.id : null;
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!isPanning) return;
    isPanning = false;
    canvas.releasePointerCapture(e.pointerId);
    if (moved) return;

    const hit = renderer.hitTest(e.clientX, e.clientY);
    if (!hit) return;

    uiState.selectedNodeId = hit.id;
    const node = hit.node;
    if (uiState.brush !== VALVE_BRUSHES.INSPECT && RESILIENCE_VALVES[uiState.brush]) {
      if (node.valves.has(uiState.brush)) {
        node.valves.delete(uiState.brush);
      } else {
        node.valves.add(uiState.brush);
        node.retryBacklogRps *= 0.25;
      }
      sim.shockwaves.push({ nodeId: node.id, age: 0, maxAge: 1.1, color: '#38bdf8' });
      audio.playValveClick();
      recomputeManifoldAndControls();
    } else {
      renderInspector();
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const dz = e.deltaY > 0 ? -0.06 : 0.06;
      renderer.zoom = Math.max(0.62, Math.min(1.45, renderer.zoom + dz));
    },
    { passive: false }
  );

  // Chaos Missions Modal
  const missionsModal = document.getElementById('missions-modal');
  function renderMissions() {
    const container = document.getElementById('missions-container');
    container.innerHTML = '';
    CHAOS_MISSIONS.forEach((m) => {
      const res = m.evaluate(sim, finops, manifold.maxHysteresisGapPct);
      const card = document.createElement('div');
      card.className = `mission-card ${res.passed ? 'passed' : ''}`;
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>Drill ${m.number}: ${m.title}</strong>
          <span style="font-family:var(--font-mono);font-weight:700;color:${res.passed ? '#10b981' : '#f59e0b'};">
            ${res.passed ? '★ STABILIZED' : `${res.score}/100`}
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
          <button class="action-btn" data-drill="${m.presetId}" style="height:26px;margin-top:4px;">Launch Incident Scenario</button>
        </div>
      `;
      card.querySelector('[data-drill]').addEventListener('click', () => {
        const p = getReactorPresetById(m.presetId);
        loadTopology(p, p.id);
        renderMissions();
      });
      container.appendChild(card);
    });
  }

  document.getElementById('btn-missions').addEventListener('click', () => {
    missionsModal.classList.add('open');
    missionsModal.setAttribute('aria-hidden', 'false');
    renderMissions();
  });
  document.getElementById('btn-close-missions').addEventListener('click', () => {
    missionsModal.classList.remove('open');
    missionsModal.setAttribute('aria-hidden', 'true');
  });

  // docker-compose Import / Envoy & TypeScript Export Modal
  const composeModal = document.getElementById('compose-modal');
  const codeBox = document.getElementById('io-code-preview');
  const importPane = document.getElementById('import-pane');
  const exportActionsRow = document.getElementById('export-actions-row');
  const composeTextarea = document.getElementById('compose-textarea');
  composeTextarea.value = SAMPLE_DOCKER_COMPOSE;

  function refreshIoModal() {
    document.querySelectorAll('[data-io-tab]').forEach((b) => {
      b.classList.toggle('emerald', b.dataset.ioTab === uiState.ioTab);
    });

    if (uiState.ioTab === 'import') {
      codeBox.style.display = 'none';
      exportActionsRow.style.display = 'none';
      importPane.style.display = 'flex';
      return;
    }

    codeBox.style.display = 'block';
    exportActionsRow.style.display = 'flex';
    importPane.style.display = 'none';

    if (uiState.ioTab === 'envoy') {
      codeBox.textContent = generateEnvoyResilienceYaml(sim);
    } else if (uiState.ioTab === 'ts') {
      codeBox.textContent = generateTypeScriptResilienceCode(sim);
    } else {
      codeBox.textContent = generatePostmortemMarkdown(sim, finops, manifold);
    }
  }

  document.getElementById('btn-compose').addEventListener('click', () => {
    composeModal.classList.add('open');
    composeModal.setAttribute('aria-hidden', 'false');
    refreshIoModal();
  });
  document.getElementById('btn-close-compose').addEventListener('click', () => {
    composeModal.classList.remove('open');
    composeModal.setAttribute('aria-hidden', 'true');
  });
  document.querySelectorAll('[data-io-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.ioTab = btn.dataset.ioTab;
      refreshIoModal();
    });
  });

  document.getElementById('btn-load-sample-compose').addEventListener('click', () => {
    composeTextarea.value = SAMPLE_DOCKER_COMPOSE;
  });

  document.getElementById('btn-run-compose-import').addEventListener('click', () => {
    const statusEl = document.getElementById('compose-import-status');
    try {
      const parsed = parseDockerComposeYaml(composeTextarea.value);
      renderer.panX = 0;
      renderer.panY = 0;
      loadTopology(parsed, '');
      statusEl.style.color = '#6ee7b7';
      statusEl.textContent = `✓ Built ${parsed.nodes.length} pressure vessels & ${parsed.edges.length} conduits!`;
      setTimeout(() => {
        composeModal.classList.remove('open');
      }, 650);
    } catch (err) {
      statusEl.style.color = '#fda4af';
      statusEl.textContent = `× ${err.message}`;
    }
  });

  function downloadBlob(filename, content, mime) {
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

  document.getElementById('btn-copy-io').addEventListener('click', (e) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(codeBox.textContent).catch(() => {});
    }
    const btn = e.currentTarget;
    const prev = btn.textContent;
    btn.textContent = '✓ Copied!';
    setTimeout(() => {
      btn.textContent = prev;
    }, 1300);
  });

  document.getElementById('btn-download-io').addEventListener('click', () => {
    const files = {
      envoy: ['envoy-resilience.yaml', 'text/yaml'],
      ts: ['resilience-middleware.ts', 'text/typescript'],
      md: ['cascade-reactor-postmortem.md', 'text/markdown'],
    };
    const [fname, mime] = files[uiState.ioTab] || files.envoy;
    downloadBlob(fname, codeBox.textContent, mime);
  });

  document.getElementById('btn-download-svg').addEventListener('click', () => {
    const svg = generateReactorSvgPoster(sim, finops, manifold);
    downloadBlob('cascade-reactor-blueprint.svg', svg, 'image/svg+xml');
  });

  // Boot & 60 FPS Simulation Loop
  window.addEventListener('resize', () => renderer.resize(), { passive: true });
  renderer.resize();
  loadTopology(REACTOR_PRESETS[0], REACTOR_PRESETS[0].id);

  let lastSec = performance.now() / 1000;
  let hudTick = 0;
  function frame(nowMs) {
    const nowSec = nowMs / 1000;
    const dt = Math.min(0.08, Math.max(0.005, nowSec - lastSec));
    lastSec = nowSec;

    stepReactorPhysics(sim, dt);
    renderer.render(sim, manifold, uiState, nowSec);

    hudTick++;
    if (hudTick % 4 === 0) {
      syncLiveTelemetryHud();
      if (missionsModal.classList.contains('open') && hudTick % 20 === 0) {
        renderMissions();
      }
    }
    requestAnimationFrame(frame);
  }
  syncLiveTelemetryHud();
  requestAnimationFrame(frame);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCascadeReactorApp, { once: true });
  } else {
    initCascadeReactorApp();
  }
}
