/**
 * Cascade Reactor (GCP & Lucidchart Edition) — Main Interactive Controller
 *
 * Powers:
 *  - Lucidchart-style Google Cloud drag-and-drop, port-to-port wiring, drop-on-node hot-swap,
 *    drop-on-wire inline splicing, and resizable GCP Region / VPC swimlane containers
 *  - Dynamic Per-Service Google Cloud Inspector (real Compute Engine machine types, Cloud SQL tiers/HA/replicas,
 *    Cloud Run vCPU/RAM/concurrency, Spanner processing units, Vertex AI/TPU models, Memorystore tiers)
 *  - Live 60-FPS traffic simulation, RPS / Latency / Cost canvas overlays, itemized GCP Bill modal,
 *    SKU-accurate hashicorp/google Terraform generator, and 5 interactive GCP Labs
 */

import { GCP_REGION_LIST } from './constants.js';
import {
  GCP_CATEGORIES,
  GCP_SERVICES,
  GCP_SERVICE_MAP,
  getServiceSkuFamily,
  resolveNodeSkuSpecs,
  searchGcpCatalog,
} from './gcp-catalog.js';
import {
  addArchitectureNode,
  addRegionContainer,
  autoLayoutArchitecture,
  connectArchitectureNodes,
  createArchitectureFromSpec,
  decodeArchitectureHash,
  duplicateArchitectureNode,
  encodeArchitectureHash,
  removeArchitectureEdge,
  removeArchitectureNode,
  setNodeSkuOrConfig,
  spliceServiceOntoEdge,
  swapArchitectureNodeService,
  syncNodesWithRegionContainers,
  UndoHistoryManager,
} from './diagram-state.js';
import {
  computeGcpHysteresisManifold,
  stepGcpPhysics,
  triggerGcpCacheStampede,
} from './hydro-solver.js';
import {
  autoFixGcpBottlenecks,
  evaluateGcpFinOps,
  formatMoneyCompact,
} from './finops-roi.js';
import {
  evaluateDataVolumeAndLag,
  formatBandwidthCompact,
  formatStorageTbCompact,
} from './data-volume-engine.js';
import {
  autoHardenSecurityPosture,
  computeIamBlastRadius,
  evaluateSecurityPosture,
} from './security-posture.js';
import {
  evaluateGenAiTokenEconomics,
  formatTokensCompact,
} from './genai-token-engine.js';
import {
  analyzeRasterDiagramImageData,
  generateSampleLucidPdfBytes,
  generateSampleLucidRasterImageData,
  importLucidDiagramFile,
  parseLucidPdfBytes,
} from './lucid-vision-importer.js';
import { GCP_TEMPLATES, getGcpTemplateById } from './presets.js';
import { GCP_CHALLENGES } from './challenges.js';
import {
  exportArchitectureJson,
  generateGcpArchitectureMarkdown,
  generateGcpDiagramSvg,
  generateGcpTerraformHcl,
  generateTypeScriptResilienceCode,
  importArchitectureJson,
  parseDockerComposeToGcp,
  SAMPLE_DOCKER_COMPOSE,
} from './compose-io.js';
import {
  CHAOS_CATEGORIES,
  CHAOS_ITEMS,
  clearAllChaosFaults,
  evaluateActiveChaosEffects,
  injectChaosFault,
  isChaosActive,
  searchChaosCatalog,
  stopChaosFault,
  toggleChaosFault,
} from './chaos-engine.js';
import {
  GUIDE_TOUR_STEPS,
  computeGuidePopoverPlacement,
} from './guide-tour.js';
import {
  GcpCanvasRenderer,
  renderChaosItemSvgIcon,
  renderGcpPaletteSvgIcon,
} from './renderer.js';
import { GcpAudioTelemetry } from './sonification.js';

function bootGcpArchitectApp() {
  const canvas = document.getElementById('stage');
  const renderer = new GcpCanvasRenderer(canvas);
  renderer.resize();

  const history = new UndoHistoryManager(50);
  const audio = new GcpAudioTelemetry();

  let arch = createArchitectureFromSpec(GCP_TEMPLATES[0]);
  let activeComplianceMode = 'GENERAL';
  let finops = evaluateGcpFinOps(arch);
  let dataTel = evaluateDataVolumeAndLag(arch);
  let secTel = evaluateSecurityPosture(arch, activeComplianceMode);
  let aiTel = evaluateGenAiTokenEconomics(arch);
  let activeTemplateId = GCP_TEMPLATES[0].id;
  let activePaletteMode = 'shapes'; // 'shapes' | 'chaos'
  let activeCategoryFilter = 'all';
  let activeChaosCategoryFilter = 'all';
  let activeExportTab = 'terraform';
  let inspectedNodeKey = null; // `${node.id}:${node.serviceId}:${node.skuId}`
  let lastChaosSignature = '__DIRTY__';

  function refreshAllTelemetry() {
    finops = evaluateGcpFinOps(arch);
    dataTel = evaluateDataVolumeAndLag(arch);
    secTel = evaluateSecurityPosture(arch, activeComplianceMode);
    aiTel = evaluateGenAiTokenEconomics(arch);
  }

  const uiState = {
    selectedNodeId: null,
    selectedEdgeId: null,
    selectedRegionId: null,
    hoveredNodeId: null,
    dropTargetNodeId: null,
    dropTargetEdgeId: null,
    chaosDropTargetNodeId: null,
    chaosDropTargetEdgeId: null,
    wiringDraft: null,
    snapGuides: null,
  };

  if (window.location.hash && window.location.hash.startsWith('#arch=')) {
    try {
      arch = decodeArchitectureHash(window.location.hash);
      activeTemplateId = 'custom';
    } catch (_) {
      arch = createArchitectureFromSpec(GCP_TEMPLATES[0]);
    }
  }

  refreshAllTelemetry();
  renderer.fitToViewport(arch);

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast-banner');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.display = 'none';
    }, 2400);
  }

  // ============================================================================
  // 1. POPULATE TOP TEMPLATE SELECTOR, LEFT GCP PALETTE, CHAOS CATALOG & REGION BUILDER
  // ============================================================================
  const tplSelect = document.getElementById('template-select');
  GCP_TEMPLATES.forEach((tpl) => {
    const opt = document.createElement('option');
    opt.value = tpl.id;
    opt.textContent = tpl.shortName;
    tplSelect.appendChild(opt);
  });
  tplSelect.value = activeTemplateId;
  tplSelect.addEventListener('change', () => loadTemplate(tplSelect.value));
  document.getElementById('btn-quick-blank').addEventListener('click', () => {
    tplSelect.value = 'blank-canvas';
    loadTemplate('blank-canvas');
  });

  // Left Sidebar Mode Tabs (GCP Shapes vs Chaos Items)
  const tabShapes = document.getElementById('tab-mode-shapes');
  const tabChaos = document.getElementById('tab-mode-chaos');
  const shapesControls = document.getElementById('shapes-controls');
  const chaosControls = document.getElementById('chaos-controls');
  const paletteScrollEl = document.getElementById('palette-scroll');
  const chaosScrollEl = document.getElementById('chaos-scroll');

  function setPaletteMode(mode) {
    activePaletteMode = mode === 'chaos' ? 'chaos' : 'shapes';
    const isChaos = activePaletteMode === 'chaos';
    tabShapes.classList.toggle('active', !isChaos);
    tabShapes.setAttribute('aria-selected', String(!isChaos));
    tabChaos.classList.toggle('active', isChaos);
    tabChaos.setAttribute('aria-selected', String(isChaos));
    shapesControls.style.display = isChaos ? 'none' : 'flex';
    chaosControls.style.display = isChaos ? 'flex' : 'none';
    paletteScrollEl.style.display = isChaos ? 'none' : 'flex';
    chaosScrollEl.style.display = isChaos ? 'flex' : 'none';
    if (isChaos) renderChaosPalette();
  }

  tabShapes.addEventListener('click', () => setPaletteMode('shapes'));
  tabChaos.addEventListener('click', () => setPaletteMode('chaos'));

  const catSelect = document.getElementById('category-select');
  GCP_CATEGORIES.forEach((c) => {
    const count = GCP_SERVICES.filter((s) => s.category === c.id).length;
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.label} (${count})`;
    catSelect.appendChild(opt);
  });
  catSelect.addEventListener('change', () => {
    activeCategoryFilter = catSelect.value;
    renderPalette();
  });

  document.getElementById('palette-search').addEventListener('input', () => renderPalette());

  function renderPalette() {
    const query = document.getElementById('palette-search').value;
    const matches = searchGcpCatalog(query, activeCategoryFilter);
    document.getElementById('catalog-count-label').textContent = String(matches.length);

    const container = document.getElementById('palette-scroll');
    container.innerHTML = '';

    for (const cat of GCP_CATEGORIES) {
      const items = matches.filter((m) => m.category === cat.id);
      if (items.length === 0) continue;

      const group = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'cat-group-title';
      title.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${cat.color};display:inline-block;"></span><span>${cat.label}</span>`;
      group.appendChild(title);

      const grid = document.createElement('div');
      grid.className = 'palette-grid';

      for (const svc of items) {
        const tile = document.createElement('div');
        tile.className = 'gcp-tile';
        tile.dataset.serviceId = svc.id;
        tile.title = `${svc.name}\n${svc.description}\n(Drag onto canvas, drop onto a node to replace, drop onto a wire to splice inline, or click to add)`;
        tile.innerHTML = `${renderGcpPaletteSvgIcon(svc, 25)}<span class="gcp-tile-name">${svc.shortName}</span>`;
        tile.addEventListener('pointerdown', (ev) => startPaletteDrag(ev, svc));
        grid.appendChild(tile);
      }

      group.appendChild(grid);
      container.appendChild(group);
    }
  }
  renderPalette();

  // Populate Chaos Categories & Interactive Chaos Items List
  const chaosCatSelect = document.getElementById('chaos-category-select');
  CHAOS_CATEGORIES.forEach((c) => {
    const count = CHAOS_ITEMS.filter((i) => i.category === c.id).length;
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.label} (${count})`;
    chaosCatSelect.appendChild(opt);
  });
  chaosCatSelect.addEventListener('change', () => {
    activeChaosCategoryFilter = chaosCatSelect.value;
    renderChaosPalette();
  });
  document.getElementById('chaos-search').addEventListener('input', () => renderChaosPalette());

  function handleStopAllChaos() {
    if (!arch.activeChaos || arch.activeChaos.length === 0) return;
    history.record(arch);
    const cleared = clearAllChaosFaults(arch);
    stepGcpPhysics(arch, 0.05);
    refreshAllTelemetry();
    lastChaosSignature = '__DIRTY__';
    renderChaosPalette();
    updateHudReadouts();
    audio.playSnap();
    showToast(`Stopped ${cleared} active chaos experiment${cleared === 1 ? '' : 's'}`);
  }

  document.getElementById('btn-stop-all-chaos').addEventListener('click', handleStopAllChaos);
  document.getElementById('btn-inspector-stop-chaos').addEventListener('click', handleStopAllChaos);

  function renderChaosPalette() {
    const query = document.getElementById('chaos-search').value;
    const matches = searchChaosCatalog(query, activeChaosCategoryFilter);
    const activeCount = Array.isArray(arch.activeChaos) ? arch.activeChaos.length : 0;

    const countEl = document.getElementById('chaos-count-label');
    countEl.textContent = activeCount > 0 ? `${activeCount} ON` : String(matches.length);
    countEl.classList.toggle('live-chaos', activeCount > 0);

    const stripEl = document.getElementById('chaos-active-strip');
    stripEl.style.display = activeCount > 0 ? 'flex' : 'none';
    document.getElementById('chaos-active-summary').textContent =
      `⚡ ${activeCount} Fault${activeCount === 1 ? '' : 's'} Active`;

    chaosScrollEl.innerHTML = '';

    for (const cat of CHAOS_CATEGORIES) {
      const items = matches.filter((m) => m.category === cat.id);
      if (items.length === 0) continue;

      const group = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'cat-group-title';
      title.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${cat.color};display:inline-block;"></span><span>${cat.label}</span>`;
      group.appendChild(title);

      const list = document.createElement('div');
      list.className = 'chaos-list-group';

      for (const item of items) {
        const running = isChaosActive(arch, item.id);
        const card = document.createElement('div');
        card.className = `chaos-card ${running ? 'active' : ''}`;
        card.dataset.chaosId = item.id;
        card.title = `${item.name}\n${item.summary}\nGCP Mitigation: ${item.gcpMitigation}\n(Click Inject or drag directly onto a specific node or wire)`;

        card.innerHTML = `
          <div class="chaos-card-left">
            <span class="chaos-icon-wrap">${renderChaosItemSvgIcon(item, cat.color, 24)}</span>
            <div class="chaos-card-text">
              <div class="chaos-card-title">${item.name}</div>
              <div class="chaos-card-sub">${item.summary}</div>
            </div>
          </div>
          <button class="chaos-inject-btn" type="button" data-inject-chaos="${item.id}">
            ${running ? 'Stop' : 'Inject'}
          </button>
        `;

        const btn = card.querySelector('.chaos-inject-btn');
        btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          history.record(arch);
          const res = toggleChaosFault(arch, item.id);
          stepGcpPhysics(arch, 0.05);
          refreshAllTelemetry();
          lastChaosSignature = '__DIRTY__';
          renderChaosPalette();
          updateHudReadouts();
          audio.playSnap();
          showToast(
            res.active
              ? `⚡ Injected ${item.name} → ${res.entry?.targetLabel || 'Architecture'}`
              : `Stopped ${item.name}`
          );
        });

        card.addEventListener('pointerdown', (ev) => startChaosDrag(ev, item, cat.color));
        list.appendChild(card);
      }

      group.appendChild(list);
      chaosScrollEl.appendChild(group);
    }
  }
  renderChaosPalette();

  // Populate Region Selectors & Service Swap Dropdown
  const addRegSelect = document.getElementById('add-region-select');
  const inspRegSelect = document.getElementById('insp-region');
  GCP_REGION_LIST.forEach((r) => {
    const opt = document.createElement('option');
    opt.value = r.code;
    opt.textContent = r.name;
    inspRegSelect.appendChild(opt);

    if (r.code !== 'global') {
      const addOpt = document.createElement('option');
      addOpt.value = r.code;
      addOpt.textContent = r.shortLabel;
      addRegSelect.appendChild(addOpt);
    }
  });
  addRegSelect.value = 'us-central1';

  const swapSelect = document.getElementById('insp-service-swap');
  GCP_SERVICES.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    swapSelect.appendChild(opt);
  });

  document.getElementById('btn-add-region').addEventListener('click', () => {
    history.record(arch);
    const code = addRegSelect.value || 'us-central1';
    const offset = arch.regions.length * 36;
    const box = addRegionContainer(arch, code, 340 + (offset % 180), 140 + (offset % 160));
    uiState.selectedRegionId = box.id;
    audio.playSnap();
    showToast(`Added ${box.title} GCP Region container`);
  });

  // ============================================================================
  // 2. TEMPLATE LOADING & PRE-TRAP INITIALIZATION
  // ============================================================================
  function loadTemplate(id) {
    const tpl = getGcpTemplateById(id);
    history.record(arch);
    arch = createArchitectureFromSpec(tpl);
    activeTemplateId = tpl.id;
    tplSelect.value = tpl.id;
    uiState.selectedNodeId = null;
    uiState.selectedEdgeId = null;
    uiState.selectedRegionId = null;
    inspectedNodeKey = null;

    if (tpl.preTrapMeltdown) {
      arch.loadMultiplier = 2.8;
      for (let i = 0; i < 90; i++) stepGcpPhysics(arch, 0.05);
      arch.loadMultiplier = 1.0;
      for (let i = 0; i < 40; i++) stepGcpPhysics(arch, 0.05);
    } else if (arch.nodes.length > 0) {
      for (let i = 0; i < 16; i++) stepGcpPhysics(arch, 0.05);
    }

    refreshAllTelemetry();
    syncGlobalControlsFromArch();
    syncInspectorMode();
    updateHudReadouts();
    renderer.fitToViewport(arch);
    showToast(`Loaded: ${tpl.name}`);
  }

  function syncGlobalControlsFromArch() {
    document.getElementById('slider-load').value = String(arch.loadMultiplier);
    document.getElementById('lbl-load-mult').textContent = `${arch.loadMultiplier.toFixed(2)}×`;
    document.getElementById('wave-select').value = arch.waveMode;
    document.getElementById('select-timeout').value = String(
      [250, 500, 1200].reduce((a, b) =>
        Math.abs(b - arch.clientTimeoutMs) < Math.abs(a - arch.clientTimeoutMs) ? b : a
      )
    );
    document.getElementById('select-retries').value = String(
      [0, 2, 3, 5].reduce((a, b) =>
        Math.abs(b - arch.maxClientRetries) < Math.abs(a - arch.maxClientRetries) ? b : a
      )
    );
  }
  syncGlobalControlsFromArch();

  // ============================================================================
  // 3. DYNAMIC PER-SERVICE GOOGLE CLOUD INSPECTOR
  // ============================================================================
  function selectNode(nodeId) {
    uiState.selectedNodeId = nodeId;
    if (nodeId) uiState.selectedEdgeId = null;
    inspectedNodeKey = null;
    syncInspectorMode();
  }

  document.getElementById('btn-deselect-node').addEventListener('click', () => {
    selectNode(null);
  });

  function syncInspectorMode() {
    const globalPane = document.getElementById('inspector-global-view');
    const nodePane = document.getElementById('inspector-node-view');
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);

    refreshAllTelemetry();

    if (!node) {
      uiState.selectedNodeId = null;
      globalPane.style.display = 'flex';
      nodePane.style.display = 'none';
      return;
    }

    globalPane.style.display = 'none';
    nodePane.style.display = 'flex';

    const key = `${node.id}:${node.serviceId}:${node.skuId}`;
    if (inspectedNodeKey !== key) {
      inspectedNodeKey = key;
      rebuildSelectedNodeForm(node);
    }
    updateSelectedNodeLiveStats(node);
  }

  function rebuildSelectedNodeForm(node) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const family = getServiceSkuFamily(svc.id);
    const specs = resolveNodeSkuSpecs(node);

    // Header badge & service identity
    document.getElementById('insp-svc-icon').innerHTML = renderGcpPaletteSvgIcon(svc, 34);
    document.getElementById('insp-svc-product').textContent = svc.name;
    document.getElementById('insp-svc-sku-pill').textContent = specs.shortSpec;
    document.getElementById('insp-svc-description').textContent = svc.description;
    document.getElementById('insp-specific-title').textContent = `${svc.shortName} Configuration`;

    document.getElementById('insp-label').value = node.label;
    swapSelect.value = svc.id;

    // Region selector (disable if service/SKU is global anycast or multi-region Spanner)
    inspRegSelect.value = node.region;
    inspRegSelect.disabled = Boolean(specs.isGlobalEffective);

    // 1. Populate Service-Specific Machine Type / Instance Size / Tier Dropdown
    const skuGroup = document.getElementById('insp-sku-group');
    const skuSelect = document.getElementById('insp-sku-select');
    const skuLabel = document.getElementById('insp-sku-label');
    if (family && family.skus && family.skus.length > 0) {
      skuGroup.style.display = 'flex';
      skuLabel.textContent = family.skuLabel || 'Instance / Tier';
      skuSelect.innerHTML = '';
      for (const s of family.skus) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent =
          s.perUnitUsd > 0 ? `${s.label} — $${s.perUnitUsd}/mo` : s.label;
        skuSelect.appendChild(opt);
      }
      skuSelect.value = specs.sku?.id || family.skus[0].id;
    } else {
      skuGroup.style.display = 'none';
    }

    // 2. Populate Service-Specific Google Cloud Console Fields (Provisioning CUD/Spot, DB Engine, HA, Read Replicas, Concurrency, Context Window, Lifecycle, Agent Profile, CMEK/VPC-SC)
    const dynWrap = document.getElementById('insp-dynamic-fields');
    dynWrap.innerHTML = '';
    if (family && Array.isArray(family.fields)) {
      for (const field of family.fields) {
        const rawVal =
          node.config && node.config[field.key] !== undefined
            ? node.config[field.key]
            : field.defaultValue;

        if (field.type === 'select') {
          const curVal =
            rawVal !== '' && rawVal !== undefined
              ? rawVal
              : field.options[0]?.value ?? '';
          const fg = document.createElement('div');
          fg.className = 'field-group';
          const lbl = document.createElement('label');
          lbl.className = 'field-label';
          lbl.textContent = field.label;
          const sel = document.createElement('select');
          sel.className = 'g-select';
          for (const o of field.options) {
            const opt = document.createElement('option');
            opt.value = String(o.value);
            opt.textContent = o.label;
            sel.appendChild(opt);
          }
          sel.value = String(curVal);
          sel.addEventListener('change', () => {
            history.record(arch);
            setNodeSkuOrConfig(arch, node.id, { config: { [field.key]: sel.value } });
            inspectedNodeKey = null;
            syncInspectorMode();
            showToast(`Updated ${field.label}`);
          });
          fg.appendChild(lbl);
          fg.appendChild(sel);
          dynWrap.appendChild(fg);
        } else if (field.type === 'toggle') {
          const row = document.createElement('label');
          row.className = 'toggle-row';
          const span = document.createElement('span');
          span.textContent = field.label;
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = Boolean(rawVal);
          cb.addEventListener('change', () => {
            history.record(arch);
            setNodeSkuOrConfig(arch, node.id, { config: { [field.key]: cb.checked } });
            inspectedNodeKey = null;
            syncInspectorMode();
            showToast(`${cb.checked ? 'Enabled' : 'Disabled'}: ${field.label}`);
          });
          row.appendChild(span);
          row.appendChild(cb);
          dynWrap.appendChild(row);
        }
      }
    }

    // 3. Show ONLY Contextual Sliders Relevant to THIS Service Archetype
    const isSource = svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS';
    const isCache = svc.behavior === 'MEM_CACHE' || svc.behavior === 'EDGE_CACHE';
    const fixedSingleUnit = isSource || svc.maxUnits <= 1;

    document.getElementById('insp-pump-group').style.display = isSource ? 'flex' : 'none';
    if (isSource) {
      document.getElementById('slider-insp-pump').value = String(node.pumpRps);
      document.getElementById('lbl-insp-pump').textContent = `${Math.round(node.pumpRps).toLocaleString()} RPS`;
    }

    document.getElementById('insp-cache-group').style.display = isCache ? 'flex' : 'none';
    if (isCache) {
      document.getElementById('slider-insp-hit').value = String(node.baseHitRate);
      document.getElementById('lbl-insp-hit').textContent = `${Math.round(node.baseHitRate * 100)}%`;
    }

    document.getElementById('insp-units-group').style.display = fixedSingleUnit ? 'none' : 'flex';
    if (!fixedSingleUnit) {
      const minSlider = document.getElementById('slider-insp-min');
      const maxSlider = document.getElementById('slider-insp-max');
      const canScaleZero = svc.behavior === 'SERVERLESS';
      minSlider.min = canScaleZero ? '0' : '1';
      minSlider.max = String(Math.max(16, svc.maxUnits));
      maxSlider.min = '1';
      maxSlider.max = String(Math.max(32, svc.maxUnits * 2));
      minSlider.value = String(node.minUnits);
      maxSlider.value = String(node.maxUnits);
      document.getElementById('lbl-units-noun').textContent = `${family?.unitNoun || 'Autoscaling Units'} (Min .. Max)`;
      document.getElementById('lbl-insp-units').textContent = `${node.minUnits} .. ${node.maxUnits}`;
    }

    // Hide resilience policy chips on pure user/botnet traffic generators
    document.getElementById('insp-policies-wrap').style.display = isSource ? 'none' : 'flex';
    document.querySelectorAll('.policy-chip').forEach((btn) => {
      btn.classList.toggle('active', node.policies.has(btn.dataset.policy));
    });
  }

  function updateSelectedNodeLiveStats(node) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const specs = resolveNodeSkuSpecs(node);
    const isSource = svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS';

    document.getElementById('insp-svc-sku-pill').textContent = specs.shortSpec;

    const dataCard = document.getElementById('insp-card-data');
    const aiCard = document.getElementById('insp-card-ai');
    const secCard = document.getElementById('insp-card-security');

    if (isSource) {
      dataCard.style.display = 'none';
      aiCard.style.display = 'none';
      secCard.style.display = 'none';
      const outRps = Math.round(node.cleanInflowRps + node.ddosInflowRps);
      document.getElementById('impact-cap').textContent = `${outRps.toLocaleString()} RPS`;
      document.getElementById('impact-cap-sub').textContent = `${specs.payloadKb} KB avg payload`;
      document.getElementById('impact-util').textContent = `${arch.loadMultiplier.toFixed(2)}×`;
      document.getElementById('impact-inflow-sub').textContent = 'surge multiplier';
      document.getElementById('impact-lat').textContent = `${arch.clientTimeoutMs} ms`;
      document.getElementById('impact-lat-sub').textContent = `SLA (${arch.maxClientRetries} retries)`;
      document.getElementById('impact-cost').textContent = '$0/mo';
      document.getElementById('impact-cost-sub').textContent = 'external client traffic';
      return;
    }

    const activeUnits = Math.max(0.5, node.currentUnits);
    const currentMaxRps = Math.round(activeUnits * specs.capacityPerUnitRps);
    const ceilMaxRps = Math.round(node.maxUnits * specs.capacityPerUnitRps);
    document.getElementById('impact-cap').textContent = `${currentMaxRps.toLocaleString()} RPS`;
    document.getElementById('impact-cap-sub').textContent =
      node.maxUnits > 1
        ? `scales up to ${ceilMaxRps.toLocaleString()} RPS`
        : `${specs.capacityPerUnitRps.toLocaleString()} RPS/unit`;

    const utilPct = Math.round(node.utilization * 100);
    const utilEl = document.getElementById('impact-util');
    utilEl.textContent = `${utilPct}%`;
    utilEl.style.color =
      utilPct > 100 ? 'var(--g-red)' : utilPct > 78 ? 'var(--g-yellow)' : 'var(--g-green)';
    document.getElementById('impact-inflow-sub').textContent = `${Math.round(node.cleanInflowRps + node.ddosInflowRps).toLocaleString()} RPS arriving`;

    document.getElementById('impact-lat').textContent = `${Math.round(node.localLatencyMs)} ms`;
    if (node.coldStartActiveMs > 25) {
      document.getElementById('impact-lat-sub').textContent = `includes +${Math.round(node.coldStartActiveMs)}ms cold-start`;
    } else if (specs.maxConnectionsPerUnit > 0) {
      const maxC = Math.round(activeUnits * specs.maxConnectionsPerUnit);
      document.getElementById('impact-lat-sub').textContent = `${node.activeConnections}/${maxC} DB conns`;
    } else if (svc.behavior === 'AI_ACCELERATOR') {
      document.getElementById('impact-lat-sub').textContent = `KV-cache VRAM ${node.kvCachePct}%`;
    } else {
      document.getElementById('impact-lat-sub').textContent = `base ${specs.baseLatencyMs}ms (${activeUnits.toFixed(1)} active)`;
    }

    document.getElementById('impact-cost').textContent = `$${(node.monthlyCostUsd || 0).toLocaleString()}/mo`;
    document.getElementById('impact-cost-sub').textContent = `$${specs.monthlyPerUnitUsd}/unit in ${node.region}`;

    if (svc.behavior === 'MEM_CACHE' || svc.behavior === 'EDGE_CACHE') {
      const saved = Math.round(node.cleanInflowRps * node.hitRate);
      document.getElementById('lbl-cache-saved').textContent = `Offloading ${saved.toLocaleString()} RPS from downstream DB`;
    }

    // Contextual Domain Deep-Dive Card 1: Data Pipeline & Storage
    const dm = node.dataMetrics;
    if (dm && (dm.isStorageSink || dm.isStreamingStage)) {
      dataCard.style.display = 'flex';
      document.getElementById('node-data-ingest').textContent = `${formatBandwidthCompact(dm.ingestMbPerSec)} (${dm.gbPerHour.toFixed(1)} GB/hr)`;
      const badgeEl = document.getElementById('node-data-badge');
      const growthRow = document.getElementById('node-data-growth-row');
      const costRow = document.getElementById('node-data-cost-row');
      const specRow = document.getElementById('node-data-special-row');

      if (dm.isStorageSink) {
        growthRow.style.display = 'flex';
        costRow.style.display = 'flex';
        document.getElementById('node-data-growth').textContent = `${formatStorageTbCompact(dm.tbPerMonth)} · ${dm.lifecycleTier || 'SSD'}`;
        document.getElementById('node-data-cost').textContent = `$${dm.storageMonthlyUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}/mo`;
        if (node.serviceId === 'bigquery') {
          const pct = Math.round(dm.bqSlotUtilizationPct);
          badgeEl.textContent = `Slots ${pct}%`;
          badgeEl.className = `diag-pill ${dm.bqSlotSaturated ? 'bad' : pct > 75 ? 'warn' : 'good'}`;
          specRow.style.display = 'flex';
          document.getElementById('node-data-special-lbl').textContent = 'BigQuery Slots';
          document.getElementById('node-data-special-val').textContent = `${dm.bqSlotsRequired} / ${dm.bqSlotsProvisioned} (${pct}%)`;
        } else {
          badgeEl.textContent = `${dm.compressionRatio}× Comp.`;
          badgeEl.className = 'diag-pill blue';
          specRow.style.display = 'none';
        }
      } else {
        growthRow.style.display = 'none';
        costRow.style.display = 'none';
        specRow.style.display = 'flex';
        badgeEl.textContent = `Lag ${dm.consumerLagSec.toFixed(1)}s`;
        badgeEl.className = `diag-pill ${dm.consumerLagSec > 15 ? 'bad' : dm.isLagging ? 'warn' : 'good'}`;
        document.getElementById('node-data-special-lbl').textContent = 'Consumer Lag (RPO)';
        document.getElementById('node-data-special-val').textContent = `${dm.consumerLagSec.toFixed(1)}s · Drain ${formatBandwidthCompact(dm.drainCapacityMbPerSec)}`;
      }
    } else {
      dataCard.style.display = 'none';
    }

    // Contextual Domain Deep-Dive Card 2: Vertex AI / TPU Token Economics & Break-Even
    const ai = node.aiMetrics;
    if (svc.behavior === 'AI_ACCELERATOR' && ai && ai.deploymentComparison) {
      aiCard.style.display = 'flex';
      const cmp = ai.deploymentComparison;
      document.getElementById('node-ai-toks').textContent = formatTokensCompact(ai.totalTokensPerSec);
      document.getElementById('node-ai-latency').textContent = `${Math.round(ai.ttftMs)} ms / ${ai.itlMs.toFixed(1)} ms`;
      document.getElementById('node-ai-api').textContent = `${formatMoneyCompact(cmp.payPerTokenMonthlyUsd)}/mo`;
      document.getElementById('node-ai-gsu').textContent = `${formatMoneyCompact(cmp.provisionedGsuMonthlyUsd)}/mo`;
      document.getElementById('node-ai-tpu').textContent = `${formatMoneyCompact(cmp.selfHostedTpuGpuMonthlyUsd)}/mo`;

      document.getElementById('node-tco-api').classList.toggle('best', cmp.recommendedBillingMode === 'PAY_PER_TOKEN');
      document.getElementById('node-tco-gsu').classList.toggle('best', cmp.recommendedBillingMode === 'PROVISIONED_GSU');
      document.getElementById('node-tco-tpu').classList.toggle('best', cmp.recommendedBillingMode === 'SELF_HOSTED_TPU');

      document.getElementById('node-ai-breakeven').textContent =
        `Break-even RPS: Prov. GSU ≥ ${cmp.breakEvenRpsForGsu} RPS · Self-Hosted TPU ≥ ${cmp.breakEvenRpsForTpu} RPS`;
    } else {
      aiCard.style.display = 'none';
    }

    // Contextual Domain Deep-Dive Card 3: Security & IAM Blast-Radius
    secCard.style.display = 'flex';
    const blast = computeIamBlastRadius(arch, node.id);
    const riskEl = document.getElementById('node-sec-risk');
    riskEl.textContent = `${blast.riskLevel} RISK`;
    riskEl.className = `diag-pill ${
      blast.riskLevel === 'CRITICAL' || blast.riskLevel === 'HIGH'
        ? 'bad'
        : blast.riskLevel === 'MEDIUM'
          ? 'warn'
          : 'good'
    }`;

    const stEl = document.getElementById('node-sec-status');
    const secStatus = node.securityStatus || 'shielded';
    if (secStatus === 'exposed') {
      stEl.textContent = 'Exposed! (Unshielded Ingress)';
      stEl.style.color = 'var(--g-red)';
    } else if (secStatus === 'violation') {
      stEl.textContent = 'Compliance Violation';
      stEl.style.color = 'var(--g-red)';
    } else if (secStatus === 'unencrypted') {
      stEl.textContent = 'No CMEK / KMS Key';
      stEl.style.color = 'var(--g-yellow)';
    } else {
      stEl.textContent = 'Shielded ✓';
      stEl.style.color = 'var(--g-green)';
    }

    const nodeLabelMap = Object.fromEntries(arch.nodes.map((n) => [n.id, n.label]));
    const storeNames = blast.reachableDataStores.map((id) => nodeLabelMap[id] || id);
    const secretNames = blast.reachableSecrets.map((id) => nodeLabelMap[id] || id);
    document.getElementById('node-sec-stores').textContent =
      storeNames.length > 0 ? storeNames.join(', ') : 'None (Isolated)';
    document.getElementById('node-sec-secrets').textContent =
      secretNames.length > 0 ? secretNames.join(', ') : 'None';
  }

  // Inspector Form Event Listeners
  document.getElementById('insp-label').addEventListener('input', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (node) node.label = e.target.value || 'GCP Service';
  });

  document.getElementById('insp-sku-select').addEventListener('change', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    history.record(arch);
    const updatedSpecs = setNodeSkuOrConfig(arch, node.id, { skuId: e.target.value });
    inspectedNodeKey = null;
    syncInspectorMode();
    audio.playSnap();
    showToast(`${node.label} → ${updatedSpecs.shortSpec} (${updatedSpecs.capacityPerUnitRps.toLocaleString()} RPS/unit)`);
  });

  inspRegSelect.addEventListener('change', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    history.record(arch);
    node.region = e.target.value;
    showToast(`Moved ${node.label} to ${node.region}`);
  });

  swapSelect.addEventListener('change', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    history.record(arch);
    swapArchitectureNodeService(arch, node.id, e.target.value);
    inspectedNodeKey = null;
    syncInspectorMode();
    audio.playSnap();
    showToast(`Replaced with ${GCP_SERVICE_MAP[e.target.value]?.name}`);
  });

  document.getElementById('slider-insp-pump').addEventListener('input', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    node.pumpRps = Number(e.target.value);
    document.getElementById('lbl-insp-pump').textContent = `${Math.round(node.pumpRps).toLocaleString()} RPS`;
  });

  document.getElementById('slider-insp-hit').addEventListener('input', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    node.baseHitRate = Number(e.target.value);
    node.hitRate = node.baseHitRate;
    document.getElementById('lbl-insp-hit').textContent = `${Math.round(node.baseHitRate * 100)}%`;
  });

  document.getElementById('slider-insp-min').addEventListener('input', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    node.minUnits = Number(e.target.value);
    if (node.maxUnits < node.minUnits) {
      node.maxUnits = node.minUnits;
      document.getElementById('slider-insp-max').value = String(node.maxUnits);
    }
    node.currentUnits = Math.max(node.minUnits, node.currentUnits);
    document.getElementById('lbl-insp-units').textContent = `${node.minUnits} .. ${node.maxUnits}`;
  });

  document.getElementById('slider-insp-max').addEventListener('input', (e) => {
    const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
    if (!node) return;
    node.maxUnits = Math.max(node.minUnits, Number(e.target.value));
    node.currentUnits = Math.min(node.maxUnits, node.currentUnits);
    document.getElementById('lbl-insp-units').textContent = `${node.minUnits} .. ${node.maxUnits}`;
  });

  document.querySelectorAll('.policy-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
      if (!node) return;
      history.record(arch);
      const pid = btn.dataset.policy;
      if (node.policies.has(pid)) node.policies.delete(pid);
      else node.policies.add(pid);
      btn.classList.toggle('active', node.policies.has(pid));
      audio.playSnap();
    });
  });

  document.getElementById('btn-dup-node').addEventListener('click', () => {
    if (!uiState.selectedNodeId) return;
    history.record(arch);
    const copy = duplicateArchitectureNode(arch, uiState.selectedNodeId);
    if (copy) {
      selectNode(copy.id);
      showToast(`Duplicated ${copy.label}`);
    }
  });

  document.getElementById('btn-del-node').addEventListener('click', () => {
    if (!uiState.selectedNodeId) return;
    history.record(arch);
    removeArchitectureNode(arch, uiState.selectedNodeId);
    selectNode(null);
    showToast('Removed component');
  });

  // ============================================================================
  // 4. GLOBAL TRAFFIC CONTROLS, OPTIMIZE & CANVAS TOOLBAR
  // ============================================================================
  document.getElementById('slider-load').addEventListener('input', (e) => {
    arch.loadMultiplier = Number(e.target.value);
    document.getElementById('lbl-load-mult').textContent = `${arch.loadMultiplier.toFixed(2)}×`;
  });

  document.getElementById('btn-normal-load').addEventListener('click', () => {
    arch.loadMultiplier = 1.0;
    syncGlobalControlsFromArch();
    showToast('Traffic returned to 1.0× normal load');
  });

  document.getElementById('btn-spike-load').addEventListener('click', () => {
    arch.loadMultiplier = 2.6;
    syncGlobalControlsFromArch();
    showToast('Triggered 2.6× traffic surge');
  });

  document.getElementById('btn-flush-cache').addEventListener('click', () => {
    triggerGcpCacheStampede(arch);
    showToast('Flushed Memorystore & Cloud CDN caches');
  });

  document.getElementById('wave-select').addEventListener('change', (e) => {
    arch.waveMode = e.target.value;
  });

  document.getElementById('select-timeout').addEventListener('change', (e) => {
    arch.clientTimeoutMs = Number(e.target.value);
  });

  document.getElementById('select-retries').addEventListener('change', (e) => {
    arch.maxClientRetries = Number(e.target.value);
  });

  function runAutoOptimize() {
    history.record(arch);
    const actions = autoFixGcpBottlenecks(arch);
    inspectedNodeKey = null;
    refreshAllTelemetry();
    syncInspectorMode();
    updateHudReadouts();
    audio.playSuccess();
    showToast(actions[0] || 'Optimized GCP architecture');
  }

  document.getElementById('btn-autofix').addEventListener('click', runAutoOptimize);
  document.getElementById('btn-banner-fix').addEventListener('click', runAutoOptimize);

  document.getElementById('select-compliance').addEventListener('change', (e) => {
    activeComplianceMode = e.target.value || 'GENERAL';
    refreshAllTelemetry();
    updateHudReadouts();
    showToast(`Compliance profile: ${secTel.complianceLabel}`);
  });

  document.getElementById('btn-harden-security').addEventListener('click', () => {
    history.record(arch);
    const actions = autoHardenSecurityPosture(arch);
    inspectedNodeKey = null;
    refreshAllTelemetry();
    syncInspectorMode();
    updateHudReadouts();
    audio.playSuccess();
    showToast(actions[0] || `Zero-Trust posture verified (${secTel.securityScore}/100 · Grade ${secTel.grade})`);
  });

  document.getElementById('btn-view-mode').addEventListener('click', (e) => {
    renderer.viewMode = renderer.viewMode === '2d' ? 'iso' : '2d';
    e.currentTarget.textContent = renderer.viewMode === 'iso' ? '2D' : '2.5D';
    e.currentTarget.classList.toggle('active', renderer.viewMode === 'iso');
  });

  document.getElementById('btn-connector-style').addEventListener('click', (e) => {
    renderer.connectorStyle = renderer.connectorStyle === 'orthogonal' ? 'curved' : 'orthogonal';
    e.currentTarget.textContent =
      renderer.connectorStyle === 'orthogonal' ? 'Ortho' : 'Curved';
  });

  document.querySelectorAll('.seg-btn[data-overlay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      renderer.overlayMode = btn.dataset.overlay;
      document.querySelectorAll('.seg-btn[data-overlay]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  document.getElementById('btn-undo').addEventListener('click', () => {
    const prev = history.undo(arch);
    if (prev) {
      arch = prev;
      refreshAllTelemetry();
      selectNode(null);
      syncGlobalControlsFromArch();
      updateHudReadouts();
      showToast('Undid last change');
    }
  });

  document.getElementById('btn-redo').addEventListener('click', () => {
    const next = history.redo(arch);
    if (next) {
      arch = next;
      refreshAllTelemetry();
      selectNode(null);
      syncGlobalControlsFromArch();
      updateHudReadouts();
      showToast('Redid change');
    }
  });

  document.getElementById('btn-autolayout').addEventListener('click', () => {
    history.record(arch);
    autoLayoutArchitecture(arch);
    renderer.fitToViewport(arch);
    showToast('Aligned architecture left-to-right');
  });

  document.getElementById('btn-zoom-in').addEventListener('click', () => {
    renderer.zoom = Math.min(1.8, renderer.zoom * 1.15);
  });

  document.getElementById('btn-zoom-out').addEventListener('click', () => {
    renderer.zoom = Math.max(0.4, renderer.zoom / 1.15);
  });

  document.getElementById('btn-fit').addEventListener('click', () => {
    renderer.fitToViewport(arch);
  });

  document.getElementById('btn-clear').addEventListener('click', () => {
    history.record(arch);
    arch.nodes = [];
    arch.edges = [];
    selectNode(null);
    showToast('Cleared canvas');
  });

  document.getElementById('btn-audio').addEventListener('click', (e) => {
    const on = audio.toggle();
    e.currentTarget.textContent = on ? 'Audio: On' : 'Audio: Off';
    e.currentTarget.classList.toggle('active', on);
  });

  // ============================================================================
  // 5. PALETTE & CHAOS DRAG-AND-DROP (DROP ON CANVAS, DROP ON NODE, DROP ON WIRE)
  // ============================================================================
  const ghostEl = document.getElementById('drag-ghost');
  let paletteDrag = null;
  let chaosDrag = null;

  function startPaletteDrag(ev, svc) {
    ev.preventDefault();
    paletteDrag = {
      svc,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
    };
    ghostEl.innerHTML = `${renderGcpPaletteSvgIcon(svc, 22)}<span>${svc.shortName}</span>`;
    ghostEl.style.left = `${ev.clientX}px`;
    ghostEl.style.top = `${ev.clientY}px`;
  }

  function startChaosDrag(ev, item, catColor) {
    ev.preventDefault();
    chaosDrag = {
      item,
      catColor,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
    };
    ghostEl.innerHTML = `${renderChaosItemSvgIcon(item, catColor, 20)}<span>⚡ ${item.name}</span>`;
    ghostEl.style.left = `${ev.clientX}px`;
    ghostEl.style.top = `${ev.clientY}px`;
  }

  window.addEventListener('pointermove', (ev) => {
    if (paletteDrag) {
      if (Math.hypot(ev.clientX - paletteDrag.startX, ev.clientY - paletteDrag.startY) > 6) {
        paletteDrag.moved = true;
        ghostEl.style.display = 'inline-flex';
      }
      ghostEl.style.left = `${ev.clientX}px`;
      ghostEl.style.top = `${ev.clientY}px`;

      const overCanvas = ev.clientX > 248 && ev.clientX < window.innerWidth - 326 && ev.clientY > 54;
      if (overCanvas && paletteDrag.moved) {
        const hitNode = renderer.hitTestNode(ev.clientX, ev.clientY);
        uiState.dropTargetNodeId = hitNode ? hitNode.id : null;
        uiState.dropTargetEdgeId = !hitNode
          ? renderer.hitTestEdge(ev.clientX, ev.clientY, 18)?.id || null
          : null;
      } else {
        uiState.dropTargetNodeId = null;
        uiState.dropTargetEdgeId = null;
      }
      return;
    }

    if (chaosDrag) {
      if (Math.hypot(ev.clientX - chaosDrag.startX, ev.clientY - chaosDrag.startY) > 6) {
        chaosDrag.moved = true;
        ghostEl.style.display = 'inline-flex';
      }
      ghostEl.style.left = `${ev.clientX}px`;
      ghostEl.style.top = `${ev.clientY}px`;

      const overCanvas = ev.clientX > 248 && ev.clientX < window.innerWidth - 326 && ev.clientY > 54;
      if (overCanvas && chaosDrag.moved) {
        if (chaosDrag.item.targetKind === 'edge') {
          const hitEdge = renderer.hitTestEdge(ev.clientX, ev.clientY, 22);
          uiState.chaosDropTargetEdgeId = hitEdge ? hitEdge.id : null;
          uiState.chaosDropTargetNodeId = !hitEdge
            ? renderer.hitTestNode(ev.clientX, ev.clientY)?.id || null
            : null;
        } else {
          const hitNode = renderer.hitTestNode(ev.clientX, ev.clientY);
          uiState.chaosDropTargetNodeId = hitNode ? hitNode.id : null;
          uiState.chaosDropTargetEdgeId = !hitNode
            ? renderer.hitTestEdge(ev.clientX, ev.clientY, 18)?.id || null
            : null;
        }
      } else {
        uiState.chaosDropTargetNodeId = null;
        uiState.chaosDropTargetEdgeId = null;
      }
      return;
    }

    handleCanvasPointerMove(ev);
  });

  window.addEventListener('pointerup', (ev) => {
    if (chaosDrag) {
      const { item, moved } = chaosDrag;
      chaosDrag = null;
      ghostEl.style.display = 'none';

      const targetNodeId = uiState.chaosDropTargetNodeId;
      const targetEdgeId = uiState.chaosDropTargetEdgeId;
      uiState.chaosDropTargetNodeId = null;
      uiState.chaosDropTargetEdgeId = null;

      if (!moved) {
        history.record(arch);
        const res = toggleChaosFault(arch, item.id);
        stepGcpPhysics(arch, 0.05);
        refreshAllTelemetry();
        lastChaosSignature = '__DIRTY__';
        renderChaosPalette();
        updateHudReadouts();
        audio.playSnap();
        showToast(
          res.active
            ? `⚡ Injected ${item.name} → ${res.entry?.targetLabel || 'Architecture'}`
            : `Stopped ${item.name}`
        );
        return;
      }

      const overCanvas = ev.clientX > 248 && ev.clientX < window.innerWidth - 326 && ev.clientY > 54;
      if (!overCanvas) return;

      history.record(arch);
      const explicitTarget = targetEdgeId
        ? { targetType: 'edge', targetId: targetEdgeId }
        : targetNodeId
          ? { targetType: 'node', targetId: targetNodeId }
          : null;
      const entry = injectChaosFault(arch, item.id, explicitTarget);
      stepGcpPhysics(arch, 0.05);
      refreshAllTelemetry();
      lastChaosSignature = '__DIRTY__';
      renderChaosPalette();
      updateHudReadouts();
      audio.playSnap();
      showToast(`⚡ Injected ${item.name} → ${entry?.targetLabel || 'Architecture'}`);
      return;
    }

    if (paletteDrag) {
      const { svc, moved } = paletteDrag;
      paletteDrag = null;
      ghostEl.style.display = 'none';

      const targetNodeId = uiState.dropTargetNodeId;
      const targetEdgeId = uiState.dropTargetEdgeId;
      uiState.dropTargetNodeId = null;
      uiState.dropTargetEdgeId = null;

      if (!moved) {
        // Quick click on palette tile drops it onto open canvas spot and auto-selects it!
        history.record(arch);
        const offset = (arch.nodes.length % 6) * 32;
        const created = addArchitectureNode(arch, {
          serviceId: svc.id,
          x: 430 + offset,
          y: 280 + offset,
        });
        selectNode(created.id);
        audio.playSnap();
        showToast(`Added ${svc.name}`);
        return;
      }

      const overCanvas = ev.clientX > 248 && ev.clientX < window.innerWidth - 326 && ev.clientY > 54;
      if (!overCanvas) return;

      history.record(arch);
      if (targetNodeId) {
        swapArchitectureNodeService(arch, targetNodeId, svc.id);
        selectNode(targetNodeId);
        audio.playSnap();
        showToast(`Replaced component with ${svc.name}`);
      } else if (targetEdgeId) {
        const world = renderer.screenToWorld(ev.clientX, ev.clientY);
        const spliced = spliceServiceOntoEdge(arch, targetEdgeId, svc.id, world.wx, world.wy);
        if (spliced) {
          selectNode(spliced.id);
          audio.playSnap();
          showToast(`Inserted ${svc.name} inline on wire`);
        }
      } else {
        const world = renderer.screenToWorld(ev.clientX, ev.clientY);
        const created = addArchitectureNode(arch, {
          serviceId: svc.id,
          x: world.wx,
          y: world.wy,
        });
        selectNode(created.id);
        audio.playSnap();
        showToast(`Added ${svc.name}`);
      }
      return;
    }

    handleCanvasPointerUp(ev);
  });

  // ============================================================================
  // 6. CANVAS INTERACTION (SELECT, MOVE WITH SNAP GUIDES, PORT WIRING, PAN, REGION RESIZE/FAILOVER)
  // ============================================================================
  let canvasInteraction = null;

  canvas.addEventListener('pointerdown', (ev) => {
    const sx = ev.clientX;
    const sy = ev.clientY;

    // 1. Region Outage Toggle Button
    const failBtn = renderer.hitTestRegionFailBtn(sx, sy);
    if (failBtn) {
      history.record(arch);
      failBtn.box.failed = !failBtn.box.failed;
      syncNodesWithRegionContainers(arch);
      showToast(
        failBtn.box.failed
          ? `Simulated ${failBtn.box.regionCode} regional outage`
          : `Restored ${failBtn.box.regionCode} region`
      );
      return;
    }

    // 2. Port Drag to Wire Nodes
    const portHit = renderer.hitTestPort(sx, sy);
    if (portHit) {
      uiState.wiringDraft = {
        fromId: portHit.nodeId,
        fromPort: portHit.side,
        startWx: portHit.wx,
        startWy: portHit.wy,
        curSx: sx,
        curSy: sy,
      };
      canvasInteraction = { mode: 'wire' };
      return;
    }

    // 3. Node Drag / Selection (or Shift+Drag to wire!)
    const nodeHit = renderer.hitTestNode(sx, sy);
    if (nodeHit) {
      if (ev.shiftKey) {
        uiState.wiringDraft = {
          fromId: nodeHit.id,
          fromPort: 'auto',
          startWx: nodeHit.x,
          startWy: nodeHit.y,
          curSx: sx,
          curSy: sy,
        };
        canvasInteraction = { mode: 'wire' };
        return;
      }

      selectNode(nodeHit.id);
      const w = renderer.screenToWorld(sx, sy);
      canvasInteraction = {
        mode: 'drag-node',
        node: nodeHit,
        offX: nodeHit.x - w.wx,
        offY: nodeHit.y - w.wy,
        recorded: false,
      };
      return;
    }

    // 4. Region Box Resize Grip
    const regResize = renderer.hitTestRegionResizer(sx, sy);
    if (regResize) {
      history.record(arch);
      canvasInteraction = {
        mode: 'resize-region',
        box: regResize.box,
        startSx: sx,
        startSy: sy,
        origW: regResize.box.width,
        origH: regResize.box.height,
      };
      return;
    }

    // 5. Region Header Drag
    const regHeader = renderer.hitTestRegionHeader(sx, sy);
    if (regHeader) {
      uiState.selectedRegionId = regHeader.id;
      selectNode(null);
      const memberNodes = arch.nodes.filter(
        (n) =>
          n.x >= regHeader.box.x &&
          n.x <= regHeader.box.x + regHeader.box.width &&
          n.y >= regHeader.box.y &&
          n.y <= regHeader.box.y + regHeader.box.height
      );
      canvasInteraction = {
        mode: 'drag-region',
        box: regHeader.box,
        members: memberNodes.map((m) => ({ node: m, dx: m.x - regHeader.box.x, dy: m.y - regHeader.box.y })),
        startSx: sx,
        startSy: sy,
        origX: regHeader.box.x,
        origY: regHeader.box.y,
        recorded: false,
      };
      return;
    }

    // 6. Wire Selection
    const edgeHit = renderer.hitTestEdge(sx, sy, 12);
    if (edgeHit) {
      selectNode(null);
      uiState.selectedEdgeId = edgeHit.id;
      return;
    }

    // 7. Empty Canvas Click -> Deselect & Pan
    selectNode(null);
    uiState.selectedEdgeId = null;
    uiState.selectedRegionId = null;
    canvasInteraction = {
      mode: 'pan',
      startSx: sx,
      startSy: sy,
      origPanX: renderer.panX,
      origPanY: renderer.panY,
    };
  });

  function handleCanvasPointerMove(ev) {
    const sx = ev.clientX;
    const sy = ev.clientY;

    if (!canvasInteraction) {
      const hoverNode = renderer.hitTestNode(sx, sy);
      uiState.hoveredNodeId = hoverNode ? hoverNode.id : null;
      const hoverPort = renderer.hitTestPort(sx, sy);
      canvas.style.cursor = hoverPort ? 'crosshair' : hoverNode ? 'grab' : 'default';
      return;
    }

    if (canvasInteraction.mode === 'wire' && uiState.wiringDraft) {
      uiState.wiringDraft.curSx = sx;
      uiState.wiringDraft.curSy = sy;
      const hoverNode = renderer.hitTestNode(sx, sy);
      uiState.hoveredNodeId = hoverNode ? hoverNode.id : null;
      return;
    }

    if (canvasInteraction.mode === 'drag-node') {
      if (!canvasInteraction.recorded) {
        history.record(arch);
        canvasInteraction.recorded = true;
      }
      const w = renderer.screenToWorld(sx, sy);
      let nx = w.wx + canvasInteraction.offX;
      let ny = w.wy + canvasInteraction.offY;

      // Lucidchart orthogonal alignment snapping against sibling nodes
      let snapX = null;
      let snapY = null;
      for (const other of arch.nodes) {
        if (other.id === canvasInteraction.node.id) continue;
        if (Math.abs(other.x - nx) < 8) {
          nx = other.x;
          snapX = other.x;
        }
        if (Math.abs(other.y - ny) < 8) {
          ny = other.y;
          snapY = other.y;
        }
      }
      uiState.snapGuides = snapX !== null || snapY !== null ? { x: snapX, y: snapY } : null;

      canvasInteraction.node.x = nx;
      canvasInteraction.node.y = ny;
      syncNodesWithRegionContainers(arch);
      return;
    }

    if (canvasInteraction.mode === 'resize-region') {
      const dx = (sx - canvasInteraction.startSx) / renderer.zoom;
      const dy = (sy - canvasInteraction.startSy) / renderer.zoom;
      canvasInteraction.box.width = Math.max(240, canvasInteraction.origW + dx);
      canvasInteraction.box.height = Math.max(160, canvasInteraction.origH + dy);
      syncNodesWithRegionContainers(arch);
      return;
    }

    if (canvasInteraction.mode === 'drag-region') {
      if (!canvasInteraction.recorded) {
        history.record(arch);
        canvasInteraction.recorded = true;
      }
      const dx = (sx - canvasInteraction.startSx) / renderer.zoom;
      const dy = (sy - canvasInteraction.startSy) / renderer.zoom;
      canvasInteraction.box.x = canvasInteraction.origX + dx;
      canvasInteraction.box.y = canvasInteraction.origY + dy;
      for (const m of canvasInteraction.members) {
        m.node.x = canvasInteraction.box.x + m.dx;
        m.node.y = canvasInteraction.box.y + m.dy;
      }
      syncNodesWithRegionContainers(arch);
      return;
    }

    if (canvasInteraction.mode === 'pan') {
      renderer.panX = canvasInteraction.origPanX + (sx - canvasInteraction.startSx);
      renderer.panY = canvasInteraction.origPanY + (sy - canvasInteraction.startSy);
    }
  }

  function handleCanvasPointerUp(ev) {
    if (!canvasInteraction) return;

    if (canvasInteraction.mode === 'wire' && uiState.wiringDraft) {
      const sx = ev.clientX;
      const sy = ev.clientY;
      const portTarget = renderer.hitTestPort(sx, sy);
      const nodeTarget = portTarget?.node || renderer.hitTestNode(sx, sy);

      if (nodeTarget && nodeTarget.id !== uiState.wiringDraft.fromId) {
        history.record(arch);
        connectArchitectureNodes(arch, uiState.wiringDraft.fromId, nodeTarget.id, {
          fromPort: uiState.wiringDraft.fromPort,
          toPort: portTarget ? portTarget.side : 'auto',
        });
        audio.playSnap();
        showToast(`Connected → ${nodeTarget.label}`);
      }
      uiState.wiringDraft = null;
    }

    uiState.snapGuides = null;
    canvasInteraction = null;
  }

  canvas.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.09 : 1 / 1.09;
      const newZoom = Math.max(0.4, Math.min(1.85, renderer.zoom * factor));
      const wx = (ev.clientX - renderer.panX) / renderer.zoom;
      const wy = (ev.clientY - renderer.panY) / renderer.zoom;
      renderer.zoom = newZoom;
      renderer.panX = ev.clientX - wx * newZoom;
      renderer.panY = ev.clientY - wy * newZoom;
    },
    { passive: false }
  );

  // Keyboard shortcuts (Delete, Undo/Redo, Escape)
  window.addEventListener('keydown', (ev) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (ev.key === 'Escape') {
      selectNode(null);
      uiState.selectedEdgeId = null;
      document.querySelectorAll('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
    } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
      if (uiState.selectedNodeId) {
        history.record(arch);
        removeArchitectureNode(arch, uiState.selectedNodeId);
        selectNode(null);
      } else if (uiState.selectedEdgeId) {
        history.record(arch);
        removeArchitectureEdge(arch, uiState.selectedEdgeId);
        uiState.selectedEdgeId = null;
      } else if (uiState.selectedRegionId) {
        history.record(arch);
        arch.regions = arch.regions.filter((r) => r.id !== uiState.selectedRegionId);
        uiState.selectedRegionId = null;
        syncNodesWithRegionContainers(arch);
      }
    } else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
      ev.preventDefault();
      const next = ev.shiftKey ? history.redo(arch) : history.undo(arch);
      if (next) {
        arch = next;
        selectNode(null);
        syncGlobalControlsFromArch();
      }
    }
  });

  window.addEventListener('resize', () => {
    renderer.resize();
  });

  // ============================================================================
  // 7. MODALS: TERRAFORM / SVG / DOCKER-COMPOSE, ITEMIZED GCP BILL & LABS
  // ============================================================================
  const exportModal = document.getElementById('export-modal');
  const exportTextarea = document.getElementById('export-textarea');
  const exportDesc = document.getElementById('export-desc');
  const applyImportBtn = document.getElementById('btn-apply-import');

  function refreshExportModalContent() {
    finops = evaluateGcpFinOps(arch);
    applyImportBtn.style.display =
      activeExportTab === 'compose' || activeExportTab === 'json' ? 'inline-flex' : 'none';

    if (activeExportTab === 'terraform') {
      exportDesc.textContent =
        'Production hashicorp/google Terraform HCL (main.tf) reflecting your exact chosen machine types, database tiers, HA modes, and autoscaling bounds:';
      exportTextarea.value = generateGcpTerraformHcl(arch, finops);
    } else if (activeExportTab === 'svg') {
      exportDesc.textContent =
        'Clean Google Cloud / Lucidchart 1600×1000 vector SVG diagram ready for design docs, Notion, or GitHub READMEs:';
      exportTextarea.value = generateGcpDiagramSvg(arch, finops);
    } else if (activeExportTab === 'typescript') {
      exportDesc.textContent =
        'Zero-dependency TypeScript resilience middleware (Singleflight, CoDel Load Shedder, Decorrelated Jitter Retry):';
      exportTextarea.value = generateTypeScriptResilienceCode(arch);
    } else if (activeExportTab === 'markdown') {
      const manifold = computeGcpHysteresisManifold(arch);
      exportDesc.textContent = 'Google Cloud Architecture & Monthly FinOps Review Document (Markdown):';
      exportTextarea.value = generateGcpArchitectureMarkdown(arch, finops, manifold);
    } else if (activeExportTab === 'compose') {
      exportDesc.textContent =
        'Paste any docker-compose.yml below and click "Import onto Canvas" to auto-map containers onto native Google Cloud services:';
      exportTextarea.value = SAMPLE_DOCKER_COMPOSE;
    } else if (activeExportTab === 'json') {
      exportDesc.textContent =
        'Lossless Diagram JSON (preserves all nodes, instance SKUs, service configs, regions, and wires):';
      exportTextarea.value = exportArchitectureJson(arch);
    }
  }

  document.getElementById('btn-export').addEventListener('click', () => {
    refreshExportModalContent();
    exportModal.classList.add('open');
  });

  document.getElementById('btn-close-export').addEventListener('click', () => {
    exportModal.classList.remove('open');
  });

  document.querySelectorAll('[data-xtab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      activeExportTab = tabBtn.dataset.xtab;
      document.querySelectorAll('[data-xtab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
      refreshExportModalContent();
    });
  });

  document.getElementById('btn-copy-code').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(exportTextarea.value);
      showToast('Copied to clipboard');
    } catch (_) {
      exportTextarea.select();
      showToast('Selected text — press Ctrl/Cmd+C');
    }
  });

  document.getElementById('btn-download-code').addEventListener('click', () => {
    const extMap = {
      terraform: 'main.tf',
      svg: 'gcp-architecture.svg',
      typescript: 'gcp-resilience.ts',
      markdown: 'gcp-architecture-review.md',
      compose: 'docker-compose.yml',
      json: 'gcp-architecture.json',
    };
    const filename = extMap[activeExportTab] || 'export.txt';
    const blob = new Blob([exportTextarea.value], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${filename}`);
  });

  document.getElementById('btn-share').addEventListener('click', async () => {
    const hash = `#arch=${encodeArchitectureHash(arch)}`;
    window.history.replaceState(null, '', hash);
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast('Copied shareable #arch=... URL');
    } catch (_) {
      showToast('Updated URL bar with shareable #arch=... state');
    }
  });

  applyImportBtn.addEventListener('click', () => {
    try {
      history.record(arch);
      if (activeExportTab === 'compose') {
        arch = parseDockerComposeToGcp(exportTextarea.value);
      } else {
        arch = importArchitectureJson(exportTextarea.value);
      }
      selectNode(null);
      renderer.fitToViewport(arch);
      exportModal.classList.remove('open');
      showToast(`Imported ${arch.nodes.length} Google Cloud components`);
    } catch (err) {
      showToast(err.message || 'Could not parse input');
    }
  });

  // Itemized Google Cloud Pricing Breakdown Modal
  const billModal = document.getElementById('bill-modal');
  function openBillModal() {
    finops = evaluateGcpFinOps(arch);
    document.getElementById('bill-summary-header').innerHTML =
      `Estimated Monthly Total: <strong style="color:var(--g-blue);font-family:var(--font-mono);">$${finops.totalMonthlyGcpUsd.toLocaleString()}/mo</strong> · ` +
      `Live Traffic: <strong>${arch.telemetry.cleanDemandRps.toLocaleString()} RPS</strong> · ` +
      `Cross-Region Egress: <strong>$${finops.crossRegionEgressUsd.toLocaleString()}/mo</strong>`;

    const tbody = document.getElementById('bill-tbody');
    tbody.innerHTML = '';
    for (const item of finops.lineItems) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${item.label}</strong></td>
        <td>${item.serviceName}</td>
        <td>${item.skuSummary}</td>
        <td><code>${item.region}</code></td>
        <td>${item.unitsText}</td>
        <td class="num">$${item.monthlyUsd.toLocaleString()}/mo</td>
      `;
      tbody.appendChild(tr);
    }
    if (finops.lineItems.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:18px;color:var(--text-muted);">No billable Google Cloud resources on canvas yet.</td></tr>`;
    }
    billModal.classList.add('open');
  }

  document.getElementById('btn-bill-drawer').addEventListener('click', openBillModal);
  document.getElementById('btn-open-bill-inline').addEventListener('click', openBillModal);
  document.getElementById('btn-close-bill').addEventListener('click', () => billModal.classList.remove('open'));

  // 5 Interactive GCP Labs Modal
  const challengesModal = document.getElementById('challenges-modal');
  function renderChallengesModal() {
    finops = evaluateGcpFinOps(arch);
    const body = document.getElementById('challenges-body');
    body.innerHTML = '';

    for (const ch of GCP_CHALLENGES) {
      const res = ch.evaluate(arch, finops);
      const card = document.createElement('div');
      card.className = `challenge-item ${res.passed ? 'passed' : ''}`;
      const checksHtml = res.checks
        .map((ck) => `<span class="check-pill ${ck.ok ? 'ok' : ''}">${ck.ok ? '✓' : '○'} ${ck.label}: ${ck.actual}</span>`)
        .join('');

      card.innerHTML = `
        <div class="challenge-top">
          <div>
            <strong style="font-size:13.5px;color:var(--text-main);">Lab ${ch.number}: ${ch.title}</strong>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${ch.goalSummary}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
            <span style="font-family:var(--font-mono);font-size:12px;font-weight:700;color:${res.passed ? 'var(--g-green)' : 'var(--text-muted)'};">${res.passed ? 'PASSED' : `${res.score}/100`}</span>
            <button class="g-btn g-btn--sm g-btn--tonal-blue" data-load-tpl="${ch.templateId}" type="button">Load Lab</button>
          </div>
        </div>
        <div class="challenge-checks">${checksHtml}</div>
        <div style="font-size:11.5px;color:var(--text-muted);">Hint: ${ch.hint}</div>
      `;
      card.querySelector('[data-load-tpl]').addEventListener('click', () => {
        loadTemplate(ch.templateId);
        challengesModal.classList.remove('open');
      });
      body.appendChild(card);
    }
  }

  document.getElementById('btn-challenges').addEventListener('click', () => {
    renderChallengesModal();
    challengesModal.classList.add('open');
  });
  document.getElementById('btn-close-challenges').addEventListener('click', () => {
    challengesModal.classList.remove('open');
  });

  // 10 Google Cloud Reference Architectures Gallery Modal
  const templatesModal = document.getElementById('templates-modal');
  function renderTemplatesGalleryModal() {
    const body = document.getElementById('templates-gallery-body');
    body.innerHTML = '';

    const grid = document.createElement('div');
    grid.className = 'tpl-gallery-grid';

    const refTemplates = GCP_TEMPLATES.filter((t) => t.id !== 'blank-canvas');
    for (const tpl of refTemplates) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `tpl-card ${activeTemplateId === tpl.id ? 'active' : ''}`;
      card.dataset.tplCardId = tpl.id;

      // Render unique GCP service icons included in this architecture template
      const uniqueSvcIds = Array.from(new Set((tpl.nodes || []).map((n) => n.serviceId)));
      const iconsHtml = uniqueSvcIds
        .map((sid) => {
          const s = GCP_SERVICE_MAP[sid];
          return s ? `<span title="${s.name}" style="display:inline-flex;">${renderGcpPaletteSvgIcon(s, 22)}</span>` : '';
        })
        .join('');

      card.innerHTML = `
        <div class="tpl-card-head">
          <span class="tpl-cat-pill">${tpl.category || 'GCP Blueprint'}</span>
          <span style="font-size:11px;font-weight:600;color:var(--text-muted);">${tpl.nodes.length} services · ${tpl.regions.length} VPC${tpl.regions.length !== 1 ? 's' : ''}</span>
        </div>
        <div style="font-size:13.5px;font-weight:700;color:var(--text-main);">${tpl.shortName.replace(/^\d+\.\s*/, '')} — ${tpl.name.split('(')[0].trim()}</div>
        <div class="tpl-icons-row">${iconsHtml}</div>
        <div class="tpl-flow">${tpl.flowSummary || ''}</div>
        <div style="font-size:11.5px;color:var(--text-muted);line-height:1.4;">${tpl.description}</div>
      `;

      card.addEventListener('click', () => {
        loadTemplate(tpl.id);
        templatesModal.classList.remove('open');
      });
      grid.appendChild(card);
    }

    body.appendChild(grid);
  }

  document.getElementById('btn-templates-gallery').addEventListener('click', () => {
    renderTemplatesGalleryModal();
    templatesModal.classList.add('open');
  });
  document.getElementById('btn-close-templates').addEventListener('click', () => {
    templatesModal.classList.remove('open');
  });
  document.getElementById('btn-new-blank').addEventListener('click', () => {
    tplSelect.value = 'blank-canvas';
    loadTemplate('blank-canvas');
    templatesModal.classList.remove('open');
  });

  // ============================================================================
  // 7B. LUCIDCHART SCREENSHOT (PNG/JPEG/WEBP), PDF & SVG ARCHITECTURE IMPORTER
  // ============================================================================
  const visionModal = document.getElementById('vision-modal');
  const visionPreviewCanvas = document.getElementById('vision-preview-canvas');
  const visionPreviewCtx = visionPreviewCanvas.getContext('2d');
  const visionDropzone = document.getElementById('vision-dropzone');
  const visionFileInput = document.getElementById('vision-file-input');
  const applyVisionBtn = document.getElementById('btn-apply-vision');

  let currentVisionSpec = null;
  let currentVisionReport = null;
  let currentVisionBackdropImg = null; // { width, height, data } or null

  function drawVisionPreview() {
    const W = visionPreviewCanvas.width;
    const H = visionPreviewCanvas.height;
    const pctx = visionPreviewCtx;

    pctx.clearRect(0, 0, W, H);
    pctx.fillStyle = '#f8f9fa';
    pctx.fillRect(0, 0, W, H);

    // Subtle Lucidchart dot matrix
    pctx.fillStyle = '#dadce0';
    for (let x = 14; x < W; x += 18) {
      for (let y = 14; y < H; y += 18) {
        pctx.fillRect(x, y, 1.2, 1.2);
      }
    }

    if (currentVisionBackdropImg && currentVisionBackdropImg.data) {
      const off = document.createElement('canvas');
      off.width = currentVisionBackdropImg.width;
      off.height = currentVisionBackdropImg.height;
      const octx = off.getContext('2d');
      const nativeData = octx.createImageData(off.width, off.height);
      nativeData.data.set(currentVisionBackdropImg.data);
      octx.putImageData(nativeData, 0, 0);

      pctx.save();
      pctx.globalAlpha = 0.42;
      pctx.drawImage(off, 0, 0, W, H);
      pctx.restore();
    }

    if (!currentVisionSpec || !Array.isArray(currentVisionSpec.nodes) || currentVisionSpec.nodes.length === 0) {
      pctx.fillStyle = '#5f6368';
      pctx.font = '600 12.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      pctx.textAlign = 'center';
      pctx.fillText('Upload/paste a Lucidchart diagram or try a 1-click sample above', W * 0.5, H * 0.5);
      pctx.textAlign = 'left';
      return;
    }

    // Compute world bounds to fit regions, wires, and detected GCP cards onto preview canvas
    const xs = [];
    const ys = [];
    for (const n of currentVisionSpec.nodes) {
      xs.push(n.x - 105, n.x + 105);
      ys.push(n.y - 55, n.y + 55);
    }
    for (const r of currentVisionSpec.regions || []) {
      xs.push(r.x - 16, r.x + r.width + 16);
      ys.push(r.y - 16, r.y + r.height + 16);
    }
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanW = Math.max(240, maxX - minX);
    const spanH = Math.max(180, maxY - minY);
    const pad = 18;
    const scale = Math.min((W - pad * 2) / spanW, (H - pad * 2) / spanH);
    const ox = (W - spanW * scale) * 0.5 - minX * scale;
    const oy = (H - spanH * scale) * 0.5 - minY * scale;

    const toPx = (wx, wy) => ({
      x: wx * scale + ox,
      y: wy * scale + oy,
    });

    // 1. Blue detected GCP Region outlines
    for (const reg of currentVisionSpec.regions || []) {
      const tl = toPx(reg.x, reg.y);
      const rw = reg.width * scale;
      const rh = reg.height * scale;
      pctx.save();
      pctx.fillStyle = 'rgba(232, 240, 254, 0.42)';
      pctx.strokeStyle = '#1a73e8';
      pctx.lineWidth = 1.6;
      pctx.setLineDash([5, 3]);
      pctx.beginPath();
      pctx.roundRect(tl.x, tl.y, rw, rh, 6);
      pctx.fill();
      pctx.stroke();
      pctx.setLineDash([]);
      pctx.fillStyle = '#174ea6';
      pctx.font = '700 9.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      pctx.fillText(`VPC: ${reg.regionCode}`, tl.x + 7, tl.y + 13);
      pctx.restore();
    }

    // 2. Traced orthogonal wire segments
    const nodeMap = Object.fromEntries(currentVisionSpec.nodes.map((n) => [n.id, n]));
    for (const edge of currentVisionSpec.edges || []) {
      const a = nodeMap[edge.from];
      const b = nodeMap[edge.to];
      if (!a || !b) continue;
      const pa = toPx(a.x, a.y);
      const pb = toPx(b.x, b.y);
      const midX = (pa.x + pb.x) * 0.5;

      pctx.save();
      pctx.strokeStyle = '#1a73e8';
      pctx.lineWidth = 1.8;
      pctx.beginPath();
      pctx.moveTo(pa.x, pa.y);
      pctx.lineTo(midX, pa.y);
      pctx.lineTo(midX, pb.y);
      pctx.lineTo(pb.x, pb.y);
      pctx.stroke();
      pctx.restore();
    }

    // 3. Green detected GCP node boxes with live service icon accents
    const cardW = Math.max(66, Math.min(108, 174 * scale));
    const cardH = Math.max(28, Math.min(44, 76 * scale));
    for (const node of currentVisionSpec.nodes) {
      const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
      const c = toPx(node.x, node.y);
      const lx = c.x - cardW * 0.5;
      const ly = c.y - cardH * 0.5;

      pctx.save();
      pctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
      pctx.strokeStyle = '#1e8e3e';
      pctx.lineWidth = 1.8;
      pctx.beginPath();
      pctx.roundRect(lx, ly, cardW, cardH, 5);
      pctx.fill();
      pctx.stroke();

      // Service color dot/accent
      pctx.fillStyle = svc.color || '#4285f4';
      pctx.beginPath();
      pctx.roundRect(lx + 2, ly + 3, 4, cardH - 6, 2);
      pctx.fill();

      pctx.fillStyle = '#202124';
      pctx.font = '700 9px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      const labelTxt = svc.shortName.length > 13 ? `${svc.shortName.slice(0, 12)}…` : svc.shortName;
      pctx.fillText(labelTxt, lx + 9, c.y + 3);
      pctx.restore();
    }
  }

  function renderVisionInspectionResult(report, backdropImg = null, sourceTitle = '') {
    currentVisionReport = report;
    currentVisionBackdropImg = backdropImg;
    currentVisionSpec = report?.spec
      ? {
          ...report.spec,
          regions: (report.spec.regions || []).map((r) => ({ ...r })),
          nodes: (report.spec.nodes || []).map((n) => ({ ...n })),
          edges: (report.spec.edges || []).map((e) => ({ ...e })),
        }
      : null;

    const nodes = currentVisionSpec?.nodes || [];
    const regions = currentVisionSpec?.regions || [];
    const edges = currentVisionSpec?.edges || [];
    const fmt = String(report?.sourceFormat || 'diagram').toUpperCase();
    const confPct = Math.round((report?.confidence || 0.88) * 100);

    document.getElementById('vision-format-pill').textContent = `${fmt} · ${confPct}%`;
    document.getElementById('vision-counts-pill').textContent = `${nodes.length} Services`;
    document.getElementById('vision-status-bar').textContent =
      nodes.length > 0
        ? `Detected ${nodes.length} GCP services, ${regions.length} VPC region${regions.length !== 1 ? 's' : ''}, and ${edges.length} traffic wires${sourceTitle ? ` from ${sourceTitle}` : ''}. Adjust any service mapping below or launch directly onto the canvas.`
        : 'No recognizable GCP service shapes detected in that file — try another Lucidchart PNG/PDF/SVG or use a sample button.';

    document.getElementById('vision-regions-row').textContent =
      regions.length > 0
        ? `Regions (${regions.length}): ${regions.map((r) => r.regionCode).join(', ')}`
        : 'Regions: Global / Default us-central1';

    document.getElementById('vision-wires-row').textContent =
      `Wires (${edges.length}): ${edges.length} live orthogonal traffic connectors reconstructed`;

    const listEl = document.getElementById('vision-nodes-list');
    listEl.innerHTML = '';

    nodes.forEach((nodeSpec) => {
      const svc = GCP_SERVICE_MAP[nodeSpec.serviceId] || GCP_SERVICE_MAP['cloud-run'];
      const row = document.createElement('div');
      row.className = 'vision-node-row';

      const iconWrap = document.createElement('span');
      iconWrap.style.display = 'inline-flex';
      iconWrap.innerHTML = renderGcpPaletteSvgIcon(svc, 20);

      const lbl = document.createElement('span');
      lbl.className = 'vision-node-lbl';
      lbl.title = nodeSpec.label;
      lbl.textContent = nodeSpec.label;

      const sel = document.createElement('select');
      sel.className = 'g-select vision-svc-select';
      sel.setAttribute('aria-label', `Select GCP Service for ${nodeSpec.label}`);
      for (const s of GCP_SERVICES) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        sel.appendChild(opt);
      }
      sel.value = svc.id;
      sel.addEventListener('change', () => {
        const nextSvc = GCP_SERVICE_MAP[sel.value];
        if (!nextSvc) return;
        const prevSvc = GCP_SERVICE_MAP[nodeSpec.serviceId];
        if (!prevSvc || nodeSpec.label === prevSvc.shortName || nodeSpec.label === prevSvc.name) {
          nodeSpec.label = nextSvc.shortName;
          lbl.textContent = nodeSpec.label;
        }
        nodeSpec.serviceId = nextSvc.id;
        if (nextSvc.isGlobalService) nodeSpec.region = 'global';
        iconWrap.innerHTML = renderGcpPaletteSvgIcon(nextSvc, 20);
        drawVisionPreview();
      });

      row.appendChild(iconWrap);
      row.appendChild(lbl);
      row.appendChild(sel);
      listEl.appendChild(row);
    });

    applyVisionBtn.disabled = nodes.length === 0;
    drawVisionPreview();
  }

  async function decodeRasterBlobForPreview(blob) {
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(blob);
        const scale = Math.min(1, 960 / Math.max(1, bmp.width, bmp.height));
        const w = Math.max(16, Math.round(bmp.width * scale));
        const h = Math.max(16, Math.round(bmp.height * scale));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const cx = c.getContext('2d');
        cx.drawImage(bmp, 0, 0, w, h);
        if (typeof bmp.close === 'function') bmp.close();
        return cx.getImageData(0, 0, w, h);
      }
    } catch (_) {
      // Fallback handled by importLucidDiagramFile
    }
    return null;
  }

  async function handleVisionFileImport(fileOrBlob, fallbackName = 'lucid-diagram.png') {
    if (!fileOrBlob) return;
    const name = fileOrBlob.name || fallbackName;
    const lower = String(name).toLowerCase();
    const mime = String(fileOrBlob.type || '').toLowerCase();
    const isRaster =
      mime.startsWith('image/') && !mime.includes('svg')
        ? true
        : /\.(png|jpe?g|webp)$/i.test(lower);

    try {
      document.getElementById('vision-status-bar').textContent = `Analyzing ${name}...`;
      let backdrop = null;
      if (isRaster) {
        backdrop = await decodeRasterBlobForPreview(fileOrBlob);
      }
      const { report } = await importLucidDiagramFile(fileOrBlob, { filename: name });
      if (!backdrop && report?.embeddedJpegBytes) {
        backdrop = await decodeRasterBlobForPreview(
          new Blob([report.embeddedJpegBytes], { type: 'image/jpeg' })
        );
      }
      renderVisionInspectionResult(report, backdrop, name);
      showToast(`Analyzed ${name} (${report.detectedNodes.length} GCP services)`);
    } catch (err) {
      document.getElementById('vision-status-bar').textContent =
        err.message || 'Could not parse diagram file.';
      showToast(err.message || 'Diagram import failed');
    }
  }

  document.getElementById('btn-import-vision').addEventListener('click', () => {
    visionModal.classList.add('open');
    drawVisionPreview();
  });

  document.getElementById('btn-close-vision').addEventListener('click', () => {
    visionModal.classList.remove('open');
  });

  visionDropzone.addEventListener('click', () => visionFileInput.click());
  visionDropzone.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      visionFileInput.click();
    }
  });

  visionFileInput.addEventListener('change', () => {
    const f = visionFileInput.files?.[0];
    if (f) handleVisionFileImport(f);
    visionFileInput.value = '';
  });

  visionDropzone.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    visionDropzone.classList.add('dragover');
  });
  visionDropzone.addEventListener('dragleave', () => {
    visionDropzone.classList.remove('dragover');
  });
  visionDropzone.addEventListener('drop', (ev) => {
    ev.preventDefault();
    visionDropzone.classList.remove('dragover');
    const f = ev.dataTransfer?.files?.[0];
    if (f) handleVisionFileImport(f);
  });

  // Active Clipboard Screenshot Paste Support (Ctrl/Cmd+V)
  window.addEventListener('paste', (ev) => {
    const tag = document.activeElement?.tagName;
    if (!visionModal.classList.contains('open') && (tag === 'INPUT' || tag === 'TEXTAREA')) {
      return;
    }
    const items = ev.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          ev.preventDefault();
          visionModal.classList.add('open');
          handleVisionFileImport(blob, 'pasted-lucidchart-screenshot.png');
          return;
        }
      }
    }
  });

  document.getElementById('btn-vision-sample-png').addEventListener('click', () => {
    const sampleImg = generateSampleLucidRasterImageData('web-ha');
    const report = analyzeRasterDiagramImageData(sampleImg, {
      filenameHint: 'sample-lucidchart-multiregion-ha.png',
    });
    renderVisionInspectionResult(report, sampleImg, 'Sample Lucidchart Screenshot (PNG)');
  });

  document.getElementById('btn-vision-sample-pdf').addEventListener('click', async () => {
    const pdfBytes = generateSampleLucidPdfBytes();
    const report = await parseLucidPdfBytes(pdfBytes);
    renderVisionInspectionResult(report, null, 'Sample Lucidchart Vector PDF');
  });

  applyVisionBtn.addEventListener('click', () => {
    if (!currentVisionSpec || !currentVisionSpec.nodes?.length) return;
    history.record(arch);
    arch = createArchitectureFromSpec(currentVisionSpec);
    activeTemplateId = 'custom';
    for (let i = 0; i < 20; i++) {
      stepGcpPhysics(arch, 0.05);
    }
    refreshAllTelemetry();
    selectNode(null);
    syncGlobalControlsFromArch();
    syncInspectorMode();
    updateHudReadouts();
    renderer.fitToViewport(arch);
    visionModal.classList.remove('open');
    audio.playSuccess();
    showToast(
      `Launched imported architecture (${arch.nodes.length} GCP services · ${arch.edges.length} live wires)`
    );
  });

  // Close backdrop on outside click
  [exportModal, billModal, challengesModal, templatesModal, visionModal].forEach((backdrop) => {
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) backdrop.classList.remove('open');
    });
  });

  // ============================================================================
  // 7C. 10-STEP INTERACTIVE HOW-TO GUIDE WITH SPOTLIGHT & DIRECTIONAL POINTERS
  // ============================================================================
  const guideLayerEl = document.getElementById('guide-tour-layer');
  const guideSpotlightEl = document.getElementById('guide-spotlight');
  const guideBeaconEl = document.getElementById('guide-beacon');
  const guidePopoverEl = document.getElementById('guide-popover');
  const guideArrowEl = document.getElementById('guide-arrow');
  const guideDotsEl = document.getElementById('guide-dots');
  const guidePrevBtn = document.getElementById('btn-guide-prev');
  const guideNextBtn = document.getElementById('btn-guide-next');
  const guideTriggerBtn = document.getElementById('btn-guide-tour');

  let guideOpen = false;
  let guideStepIdx = 0;

  function resolveGuideTargetRect(step) {
    if (step.targetSelector === '@canvas-center') {
      const leftPad = 282;
      const rightPad = 358;
      const w = Math.max(240, window.innerWidth - leftPad - rightPad);
      const h = Math.max(180, Math.min(310, window.innerHeight - 455));
      return { left: leftPad, top: 138, width: w, height: h };
    }

    const isVisibleEl = (node) =>
      Boolean(
        node &&
          node.getClientRects().length > 0 &&
          window.getComputedStyle(node).visibility !== 'hidden'
      );

    const primarySel = step.groupSelector || step.targetSelector;
    let el = document.querySelector(primarySel);
    if (!isVisibleEl(el)) {
      el = document.querySelector(step.targetSelector);
    }
    if (!isVisibleEl(el)) {
      el = document.getElementById('right-inspector') || document.getElementById('topbar');
    }
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      width: Math.max(28, r.width),
      height: Math.max(24, r.height),
    };
  }

  function positionGuideTourElements() {
    if (!guideOpen) return;
    const step = GUIDE_TOUR_STEPS[guideStepIdx] || GUIDE_TOUR_STEPS[0];
    const targetRect = resolveGuideTargetRect(step);
    const popRect = guidePopoverEl.getBoundingClientRect();

    const layout = computeGuidePopoverPlacement(
      targetRect,
      {
        width: popRect.width || 344,
        height: popRect.height || 232,
      },
      {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      step.preferredSide
    );

    guideSpotlightEl.style.left = `${layout.spotlight.left}px`;
    guideSpotlightEl.style.top = `${layout.spotlight.top}px`;
    guideSpotlightEl.style.width = `${layout.spotlight.width}px`;
    guideSpotlightEl.style.height = `${layout.spotlight.height}px`;

    guideBeaconEl.style.left = `${layout.beaconX}px`;
    guideBeaconEl.style.top = `${layout.beaconY}px`;

    guidePopoverEl.style.left = `${layout.cardLeft}px`;
    guidePopoverEl.style.top = `${layout.cardTop}px`;

    guideArrowEl.dataset.arrowSide = layout.arrowSide;
    if (layout.arrowSide === 'top' || layout.arrowSide === 'bottom') {
      guideArrowEl.style.left = `${layout.arrowOffsetPx}px`;
      guideArrowEl.style.top = '';
    } else {
      guideArrowEl.style.top = `${layout.arrowOffsetPx}px`;
      guideArrowEl.style.left = '';
    }
  }

  function applyGuideStepUiContext(step) {
    const mode = step.uiMode || {};
    if (mode.paletteMode) {
      setPaletteMode(mode.paletteMode);
    }

    const rightInspEl = document.getElementById('right-inspector');
    if (mode.selectSampleNode) {
      const preferredOrder = [
        'cloud-sql',
        'compute-engine',
        'cloud-run',
        'gke',
        'cloud-spanner',
        'alloydb',
        'vertex-ai',
      ];
      let sampleNode = null;
      for (const sid of preferredOrder) {
        sampleNode = arch.nodes.find((n) => n.serviceId === sid);
        if (sampleNode) break;
      }
      if (!sampleNode) {
        sampleNode = arch.nodes.find((n) => {
          const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
          return b !== 'SOURCE_CLEAN' && b !== 'SOURCE_DDOS';
        });
      }
      if (sampleNode) {
        selectNode(sampleNode.id);
      }
      if (rightInspEl) rightInspEl.scrollTop = 0;
    } else {
      if (uiState.selectedNodeId) {
        selectNode(null);
      }
      if (rightInspEl) rightInspEl.scrollTop = 0;
    }
  }

  function goToGuideStep(nextIdx) {
    guideStepIdx = Math.max(0, Math.min(GUIDE_TOUR_STEPS.length - 1, nextIdx));
    const step = GUIDE_TOUR_STEPS[guideStepIdx];

    applyGuideStepUiContext(step);

    document.getElementById('guide-step-badge').textContent =
      `Step ${step.step} of ${GUIDE_TOUR_STEPS.length}`;
    document.getElementById('guide-step-cat').textContent = step.categoryTag;
    document.getElementById('guide-step-title').textContent = step.title;
    document.getElementById('guide-step-body').textContent = step.body;
    document.getElementById('guide-step-tip').textContent = `Tip: ${step.tip}`;

    guidePrevBtn.disabled = guideStepIdx === 0;
    guidePrevBtn.style.opacity = guideStepIdx === 0 ? '0.45' : '1';
    guideNextBtn.textContent =
      guideStepIdx === GUIDE_TOUR_STEPS.length - 1 ? 'Finish ✓' : 'Next →';

    guideDotsEl.innerHTML = '';
    GUIDE_TOUR_STEPS.forEach((s, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `guide-dot ${i === guideStepIdx ? 'active' : ''}`;
      dot.title = `Step ${s.step}: ${s.title}`;
      dot.setAttribute('aria-label', `Jump to Step ${s.step}`);
      dot.addEventListener('click', () => {
        audio.playSnap();
        goToGuideStep(i);
      });
      guideDotsEl.appendChild(dot);
    });

    positionGuideTourElements();
  }

  function openGuideTour(startIdx = 0) {
    document.querySelectorAll('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
    guideOpen = true;
    guideLayerEl.style.display = 'block';
    guideLayerEl.setAttribute('aria-hidden', 'false');
    guideTriggerBtn.classList.add('active');
    goToGuideStep(startIdx);
    audio.playSnap();
  }

  function closeGuideTour() {
    if (!guideOpen) return;
    guideOpen = false;
    guideLayerEl.style.display = 'none';
    guideLayerEl.setAttribute('aria-hidden', 'true');
    guideTriggerBtn.classList.remove('active');
    setPaletteMode('shapes');
    if (uiState.selectedNodeId) selectNode(null);
  }

  guideTriggerBtn.addEventListener('click', () => {
    if (guideOpen) closeGuideTour();
    else openGuideTour(0);
  });

  document.getElementById('btn-guide-close').addEventListener('click', closeGuideTour);

  guidePrevBtn.addEventListener('click', () => {
    if (guideStepIdx > 0) {
      audio.playSnap();
      goToGuideStep(guideStepIdx - 1);
    }
  });

  guideNextBtn.addEventListener('click', () => {
    if (guideStepIdx < GUIDE_TOUR_STEPS.length - 1) {
      audio.playSnap();
      goToGuideStep(guideStepIdx + 1);
    } else {
      audio.playSuccess();
      closeGuideTour();
      showToast('Completed 10-Step GCP Live Architect Guide!');
    }
  });

  window.addEventListener('keydown', (ev) => {
    if (!guideOpen) return;
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      closeGuideTour();
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      guideNextBtn.click();
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      guidePrevBtn.click();
    }
  });

  window.addEventListener('resize', () => {
    if (guideOpen) positionGuideTourElements();
  });

  // ============================================================================
  // 8. LIVE 60-FPS PHYSICS & TELEMETRY RENDER LOOP
  // ============================================================================
  let lastFrameMs = performance.now();
  let hudTick = 0;

  function frame(nowMs) {
    const dt = Math.min(0.05, Math.max(0.004, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    stepGcpPhysics(arch, dt);
    hudTick++;

    if (hudTick % 4 === 0) {
      refreshAllTelemetry();
      audio.update(arch.telemetry);
      updateHudReadouts();
    }

    renderer.render(arch, uiState, nowMs / 1000);
    requestAnimationFrame(frame);
  }

  function updateHudReadouts() {
    const t = arch.telemetry;

    const cleanShort = formatMoneyCompact(t.cleanDemandRps).replace('$', '');
    const ddosShort = formatMoneyCompact(t.ddosDemandRps).replace('$', '');
    const demandTxt =
      t.ddosDemandRps > 50
        ? `${cleanShort}+${ddosShort} DDoS`
        : `${t.cleanDemandRps.toLocaleString()} RPS`;
    document.getElementById('kpi-demand').textContent = demandTxt;

    const gpEl = document.getElementById('kpi-goodput');
    gpEl.textContent = `${t.goodputPct.toFixed(1)}%`;
    gpEl.className = `kpi-value ${t.goodputPct >= 96 ? 'good' : t.goodputPct >= 80 ? 'warn' : 'bad'}`;

    const p99El = document.getElementById('kpi-p99');
    p99El.textContent = `${t.endToEndP99Ms} ms`;
    p99El.className = `kpi-value ${t.endToEndP99Ms < 130 ? 'good' : t.endToEndP99Ms < 320 ? 'warn' : 'bad'}`;

    document.getElementById('kpi-bill').textContent = `${formatMoneyCompact(finops.totalMonthlyGcpUsd)}/mo ▾`;
    document.getElementById('zoom-label').textContent = `${Math.round(renderer.zoom * 100)}%`;

    // Global Overview Pane updates
    const healthCard = document.getElementById('health-banner-card');
    healthCard.className = `health-card ${t.bottleneckSeverity || 'healthy'}`;
    document.getElementById('health-banner-text').textContent = t.bottleneckSummary || 'Ready.';
    document.getElementById('btn-banner-fix').style.display =
      t.bottleneckSeverity === 'warning' || t.bottleneckSeverity === 'critical'
        ? 'inline-flex'
        : 'none';

    // Active Chaos & GCP Mitigation Playbook Card (only rebuilds DOM when active chaos status changes)
    const chaosState = arch._chaosEffects || evaluateActiveChaosEffects(arch);
    const chaosSig = (chaosState.activeSummaries || [])
      .map((s) => `${s.chaosId}:${s.targetLabel}:${s.statusNote}`)
      .join('|');
    if (chaosSig !== lastChaosSignature) {
      lastChaosSignature = chaosSig;
      renderChaosPalette();
      const chaosCard = document.getElementById('active-chaos-card');
      const chaosListEl = document.getElementById('active-chaos-list');
      if (chaosState.activeCount > 0) {
        chaosCard.style.display = 'flex';
        chaosListEl.innerHTML = '';
        for (const s of chaosState.activeSummaries) {
          const itemEl = document.createElement('div');
          itemEl.className = 'active-chaos-item';
          itemEl.innerHTML = `
            <div class="active-chaos-head">
              <span class="active-chaos-name">⚡ ${s.name} · ${s.targetLabel}</span>
              <button class="active-chaos-stop" type="button" title="Stop ${s.name}" data-stop-chaos="${s.chaosId}">✕</button>
            </div>
            <div class="active-chaos-status">${s.statusNote}</div>
            <div class="active-chaos-mitigation"><strong>GCP Fix:</strong> ${s.gcpMitigation}</div>
          `;
          itemEl.querySelector('[data-stop-chaos]').addEventListener('click', () => {
            history.record(arch);
            stopChaosFault(arch, s.chaosId);
            stepGcpPhysics(arch, 0.05);
            refreshAllTelemetry();
            lastChaosSignature = '__DIRTY__';
            renderChaosPalette();
            updateHudReadouts();
            audio.playSnap();
            showToast(`Stopped ${s.name}`);
          });
          chaosListEl.appendChild(itemEl);
        }
      } else {
        chaosCard.style.display = 'none';
        chaosListEl.innerHTML = '';
      }
    }

    document.getElementById('fin-compute').textContent = `$${finops.computeMonthlyUsd.toLocaleString()}/mo`;
    document.getElementById('fin-db').textContent = `$${finops.databaseMonthlyUsd.toLocaleString()}/mo`;
    document.getElementById('fin-edge').textContent = `$${finops.edgeSecurityMonthlyUsd.toLocaleString()}/mo`;
    document.getElementById('fin-ai').textContent = `$${finops.aiAnalyticsMonthlyUsd.toLocaleString()}/mo`;
    document.getElementById('fin-egress').textContent = `$${finops.crossRegionEgressUsd.toLocaleString()}/mo`;
    document.getElementById('fin-total').textContent = `$${finops.totalMonthlyGcpUsd.toLocaleString()}/mo`;

    // Multi-Lens Diagnostics Summary updates
    if (dataTel) {
      document.getElementById('diag-data-ingest').textContent =
        `${formatBandwidthCompact(dataTel.totalIngestMbPerSec)} · ${dataTel.totalGbPerHour.toFixed(1)} GB/hr`;
      document.getElementById('diag-data-growth').textContent =
        `${formatStorageTbCompact(dataTel.totalStorageTbPerMonth)} ($${Math.round(dataTel.totalStorageMonthlyUsd).toLocaleString()}/mo)`;
      const lagEl = document.getElementById('diag-data-lag');
      lagEl.textContent = `Lag ${dataTel.maxConsumerLagSec.toFixed(1)}s`;
      lagEl.className = `diag-pill ${
        dataTel.maxConsumerLagSec > 15
          ? 'bad'
          : dataTel.laggingPipelinesCount > 0
            ? 'warn'
            : 'good'
      }`;
    }

    if (secTel) {
      const gradeEl = document.getElementById('diag-sec-grade');
      gradeEl.textContent = `${secTel.securityScore}/100 · Grade ${secTel.grade}`;
      gradeEl.className = `diag-pill ${
        secTel.securityScore >= 85 ? 'good' : secTel.securityScore >= 65 ? 'warn' : 'bad'
      }`;
      const topFinding = secTel.findings?.[0];
      document.getElementById('diag-sec-finding').textContent = topFinding
        ? `${topFinding.severity}: ${topFinding.title}`
        : `All ${secTel.complianceLabel} controls verified.`;
    }

    const aiSectionEl = document.getElementById('diag-ai-section');
    if (aiTel && aiTel.hasAiNodes) {
      aiSectionEl.style.display = 'flex';
      document.getElementById('diag-ai-toks').textContent =
        `${formatTokensCompact(aiTel.totalTokensPerSec)} · TTFT ${Math.round(aiTel.avgTtftMs)}ms`;
      document.getElementById('diag-ai-api').textContent = `${formatMoneyCompact(aiTel.totalPayPerTokenUsd)}/mo`;
      document.getElementById('diag-ai-gsu').textContent = `${formatMoneyCompact(aiTel.totalProvisionedUsd)}/mo`;
      document.getElementById('diag-ai-tpu').textContent = `${formatMoneyCompact(aiTel.totalSelfHostedUsd)}/mo`;

      const minAiUsd = Math.min(
        aiTel.totalPayPerTokenUsd,
        aiTel.totalProvisionedUsd,
        aiTel.totalSelfHostedUsd
      );
      document.getElementById('tco-col-api').classList.toggle('best', aiTel.totalPayPerTokenUsd === minAiUsd);
      document.getElementById('tco-col-gsu').classList.toggle('best', aiTel.totalProvisionedUsd === minAiUsd && aiTel.totalPayPerTokenUsd !== minAiUsd);
      document.getElementById('tco-col-tpu').classList.toggle(
        'best',
        aiTel.totalSelfHostedUsd === minAiUsd &&
          aiTel.totalPayPerTokenUsd !== minAiUsd &&
          aiTel.totalProvisionedUsd !== minAiUsd
      );
    } else {
      aiSectionEl.style.display = 'none';
    }

    // Selected Component Live Impact updates
    if (uiState.selectedNodeId) {
      const node = arch.nodes.find((n) => n.id === uiState.selectedNodeId);
      if (node) updateSelectedNodeLiveStats(node);
      else selectNode(null);
    }
  }

  updateHudReadouts();
  requestAnimationFrame(frame);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootGcpArchitectApp);
  } else {
    bootGcpArchitectApp();
  }
}
