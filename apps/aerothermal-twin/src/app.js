/**
 * AeroThermal Twin — Main Interactive Controller
 * Connects MicroclimateSolver (D2Q9 LBM + Solar/UTCI), AeroThermalRenderer (2.5D Canvas),
 * Urban Sculptor brushes, Split-Screen Baseline Comparator, Compass Wind Rose, and Diurnal Time-Lapse.
 */

import { BRUSHES, CANOPY, CANOPY_PROPS, GROUND, GROUND_PROPS, ROOF, ROOF_PROPS } from './constants.js';
import { getAQICategory, stepAirQuality } from './airquality.js';
import { getHumidityCategory, stepHumidity } from './humidity.js';
import { MicroclimateSolver } from './lbm.js';
import { ALTITUDE_LAYERS } from './plumes.js';
import { applyAutoCoolPlan, getPresetById, listPresetMeta } from './presets.js';
import { AeroThermalRenderer, buildAqiLegendSpec, buildRhLegendSpec, buildThermalLegendSpec, sampleUtciRGB } from './renderer.js';
import {
  computePedestrianRoutes,
  formatWalkTime,
  getDefaultRouteEndpoints,
  snapToNearestWalkable,
} from './routing.js';
import {
  computeCoolingEconomics,
  formatCurrencyCompact,
  optimizeCoolingPlan,
} from './economics.js';
import {
  evaluateMission,
  getMissionById,
  listMissions,
  loadMissionProgress,
  recordMissionResult,
  setupMissionScenario,
} from './challenges.js';
import {
  computeCityDiurnalSeries,
  computeDiurnalProfile,
  DIURNAL_STRESS_BANDS,
} from './diurnal.js';
import {
  exportBlueprintJSON,
  exportGeoJSON,
  getSampleGeoJSON,
  importCityFile,
  importGeoJSON,
  listSampleGeoJSONDistricts,
} from './blueprint-io.js';
import {
  computeVerticalCanyonSlice,
  sampleSliceField,
  SLICE_MAX_ALTITUDE_M,
} from './slice.js';
import {
  clamp,
  cToF,
  formatDayOfYear,
  formatDeltaTemp,
  formatSolarHour,
  formatTemp,
  getUTCIStressCategory,
  listClimateScenarios,
} from './solar.js';
import {
  exportClimatePosterPng,
  exportClimatePosterSvg,
  exportClimateReportMarkdown,
} from './poster-export.js';

const BRUSH_ICONS = {
  tree: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="9.5" r="6.5" fill="#10b981"/><path d="M12 15v7M9 22h6" stroke="#a16207" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  green_roof: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><polygon points="3,12 12,6 21,12 12,18" fill="#84cc16"/><path d="M5 13.5v5.5l7 3 7-3v-5.5" stroke="#94a3b8" stroke-width="1.8"/></svg>`,
  limestone: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="8" height="7" rx="1.5" fill="#e7e0cf"/><rect x="13" y="4" width="8" height="7" rx="1.5" fill="#d6cbb5"/><rect x="3" y="13" width="11" height="7" rx="1.5" fill="#d6cbb5"/><rect x="16" y="13" width="5" height="7" rx="1.5" fill="#e7e0cf"/></svg>`,
  water: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M12 3c4.5 5.4 7 8.8 7 12a7 7 0 1 1-14 0c0-3.2 2.5-6.6 7-12Z" fill="#38bdf8"/></svg>`,
  shade_sail: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M3 8 Q12 12 21 6 Q16 14 20 19 Q12 15 4 19 Q8 13 3 8Z" fill="#fbbf24"/></svg>`,
  tower: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><rect x="5" y="4" width="14" height="18" rx="1.5" fill="#94a3b8"/><path d="M9 8h2M13 8h2M9 12h2M13 12h2M9 16h2M13 16h2" stroke="#0f172a" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  demolish: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="#f87171" stroke-width="2.4" stroke-linecap="round"/></svg>`,
  probe: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="6" stroke="#c084fc" stroke-width="2.2"/><path d="M16 16l5 5" stroke="#c084fc" stroke-width="2.2" stroke-linecap="round"/></svg>`,
};

function compassCardinal(deg) {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}

class AeroThermalApp {
  constructor() {
    this.canvas = document.getElementById('stage');
    this.solver = new MicroclimateSolver();
    this.baselineSolver = new MicroclimateSolver();
    this.renderer = new AeroThermalRenderer(this.canvas);

    this.currentPresetId = 'phoenix';
    this.climateScenario = 'summer';
    this.activeBrush = 'tree';
    this.brushRadius = 1;
    this.unit = 'C';
    this.diurnalPlaying = false;
    this.diurnalSpeedHrsPerSec = 1.65;
    this.undoStack = [];
    this.hasSculpted = false;
    this._lastLegendKey = '';

    // 3D Pedestrian Walkability (Coolest Path Finder) state
    this.routeEnabled = false;
    this.routeStart = null;
    this.routeEnd = null;
    this.routePlaceTarget = null; // 'a' | 'b' | null
    this.draggingPin = null;      // 'a' | 'b' | null
    this.routeData = null;
    this.baselineRouteData = null;

    // Urban Cooling ROI & Budget Optimizer state (M12)
    this.roiOpen = false;
    this.roiBudgetUSD = 400000;

    // 24-Hour Diurnal Thermal Sparklines & Hourly Stress Histogram state (M13)
    this.diurnalOpen = false;
    this.diurnalMetric = 'mean'; // 'mean' | 'peak'
    this.diurnalHoverHour = null;
    this.diurnalProfile = null;
    this._baselineDiurnalSeries = null;
    this._diurnalDirty = true;
    this._diurnalBaselineDirty = true;
    this._diurnalScrubbing = false;
    this._diurnalChartGeom = null;

    // Custom City Blueprint & GeoJSON Footprint I/O state (M14)
    this.blueprintOpen = false;
    this.currentCityMeta = {
      id: 'phoenix',
      name: 'Phoenix Sun-Baked Plaza',
      shortName: 'Phoenix Plaza',
      tagline: '',
      palette: null,
      originLon: -112.074,
    };
    this.customLoadedLayout = null;
    this.activeSampleId = null;

    // 2D Vertical Cross-Section Canyon Slice Inspector state (M15)
    this.sliceOpen = false;
    this.sliceAxis = 'x';
    this.sliceIndex = Math.floor(this.solver.ny * 0.5);
    this.sliceShowVectors = true;
    this.sliceShowVortex = true;
    this.sliceShowSunRays = true;
    this.sliceData = null;
    this.sliceHover = null;
    this._sliceChartGeom = null;
    this._sliceFieldCanvas = document.createElement('canvas');
    this._sliceFieldCtx = this._sliceFieldCanvas.getContext('2d');
    this._sliceFieldImg = null;
    this.renderer.sliceConfig = {
      axis: this.sliceAxis,
      index: this.sliceIndex,
      zMaxM: SLICE_MAX_ALTITUDE_M,
    };

    // Guided Urban-Cooling Challenges & Scored Scenarios state (M19)
    this.missionsOpen = false;
    this.selectedMissionId = 'desert_oasis';
    this.activeMissionId = null;
    this.missionHintVisible = false;
    this.missionProgress = loadMissionProgress();
    this.activeMissionEval = null;

    // High-Resolution Architectural Report & SVG/PNG Poster Exporter state (M20)
    this.posterOpen = false;
    this.posterTheme = 'dark';
    this.posterLayer = 'utci';
    this._lastPosterSvgResult = null;

    // Pointer interaction states
    this.isPainting = false;
    this.lastPaintCell = null;
    this.isOrbiting = false;
    this.isPanning = false;
    this.isDraggingSplit = false;
    this.lastPointer = { x: 0, y: 0 };
    this.hoverScreen = { x: 0, y: 0 };
    this.isPointerOverCanvas = false;

    this._lastFrameMs = performance.now();
    this._kpiAccumSec = 0;

    this._buildUI();
    this._bindEvents();
    this._handleResize();

    // Load captivating initial scene (Phoenix Sun-Baked Plaza at 14:30 golden peak heat)
    this.loadPreset('phoenix');
    requestAnimationFrame((ts) => this._loop(ts));
  }

  _buildUI() {
    // 1. Preset Pills
    const presetContainer = document.getElementById('preset-pills');
    const presets = listPresetMeta();
    for (const p of presets) {
      const btn = document.createElement('button');
      btn.className = 'preset-btn';
      btn.dataset.preset = p.id;
      btn.textContent = p.shortName;
      btn.title = `${p.name} — ${p.tagline}`;
      btn.addEventListener('click', () => this.loadPreset(p.id));
      presetContainer.appendChild(btn);
    }

    // 2. Seasonal Climate Scenario Matrix Pills (M11)
    const climateContainer = document.getElementById('climate-pills');
    for (const sc of listClimateScenarios()) {
      const btn = document.createElement('button');
      btn.className = 'climate-btn';
      btn.dataset.scenario = sc.id;
      btn.title = `${sc.name} — ${sc.desc}`;
      btn.innerHTML = `<span class="climate-dot" style="background:${sc.accent}"></span><span>${sc.short}</span>`;
      btn.addEventListener('click', () => this.setClimateScenario(sc.id));
      climateContainer.appendChild(btn);
    }

    // 3. Sculptor Brushes
    const brushList = document.getElementById('brush-list');
    for (const b of BRUSHES) {
      const btn = document.createElement('button');
      btn.className = 'brush-btn';
      btn.dataset.brush = b.id;
      btn.title = `${b.label} [${b.key}]: ${b.desc}`;
      btn.innerHTML = `
        <span class="brush-swatch" style="background:${b.color}22;">${BRUSH_ICONS[b.id] || ''}</span>
        <span class="brush-meta"><span class="brush-name">${b.short}</span></span>
        <span class="brush-key">${b.key}</span>
      `;
      btn.addEventListener('click', () => this.selectBrush(b.id));
      brushList.appendChild(btn);
    }

    // 4. Built-in Sample GeoJSON Districts (M14)
    const sampleList = document.getElementById('bp-sample-list');
    if (sampleList) {
      for (const s of listSampleGeoJSONDistricts()) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'bp-sample-card';
        card.dataset.sample = s.id;
        card.innerHTML = `
          <div class="bp-sample-top">
            <span class="bp-sample-name"><span class="bp-sample-dot" style="background:${s.accent}"></span>${s.name}</span>
            <span class="bp-sample-region">${s.region}</span>
          </div>
          <div class="bp-sample-desc">${s.summary}</div>
        `;
        card.addEventListener('click', () => this.loadSampleGeoJSON(s.id));
        sampleList.appendChild(card);
      }
    }

    // 5. Guided Urban-Cooling Missions List (M19)
    this._renderMissionList();
    this._renderMissionDetail();

    this.selectBrush('tree');
    this._updateLegend(true);
  }

  _bindEvents() {
    window.addEventListener('resize', () => this._handleResize());

    // Brush size buttons
    document.querySelectorAll('#size-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.brushRadius = Number(btn.dataset.radius);
        this.renderer.brushRadius = this.brushRadius;
        document.querySelectorAll('#size-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    // Visualization layer selector (UTCI / Surf / Wind / Curl / AQI / RH%)
    document.querySelectorAll('#layer-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setLayer(btn.dataset.layer);
      });
    });

    // Arterial traffic intensity switcher (Calm / Rush / Peak) (M17)
    document.querySelectorAll('#traffic-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setTrafficLevel(btn.dataset.traffic);
      });
    });

    // Ambient Humidity slider & climate presets (Arid 18% / Mild 45% / Humid 75%) (M18)
    const humSlider = document.getElementById('humidity-slider');
    if (humSlider) {
      humSlider.addEventListener('input', () => {
        this._setAmbientHumidity(Number(humSlider.value));
      });
    }
    document.querySelectorAll('#humidity-preset-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setAmbientHumidity(Number(btn.dataset.rh));
      });
    });

    // Overlay toggle chips
    const bindToggle = (id, key) => {
      const el = document.getElementById(id);
      el.addEventListener('click', () => {
        this.renderer.options[key] = !this.renderer.options[key];
        el.classList.toggle('active', this.renderer.options[key]);
      });
    };
    bindToggle('tog-ribbons', 'showRibbons');
    bindToggle('tog-shadows', 'showShadows');
    bindToggle('tog-eddies', 'showEddies');
    bindToggle('tog-isotherms', 'showIsotherms');
    bindToggle('tog-plumes', 'showPlumes');

    // Stratified 2.5D altitude slice selector (1.5m Street / 15m Mid / 35m Roof)
    document.querySelectorAll('#altitude-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const alt = btn.dataset.altitude || 'street';
        this.renderer.options.altitude = alt;
        document.querySelectorAll('#altitude-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        this.renderer.streamlines.reset(this.solver, alt);
        this.renderer.baselineStreamlines.reset(this.baselineSolver, alt);
        this._updateLegend(true);
        this._updateKPIs();
      });
    });

    // WebGL2 256×256 GPU / CPU LBM Engine backend toggle (M16)
    document.querySelectorAll('#engine-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.engine === 'gpu' ? 'gpu' : 'cpu';
        this._setEngineMode(nextMode);
      });
    });

    // Top bar actions
    document.getElementById('btn-autocool').addEventListener('click', () => {
      this._pushUndo();
      applyAutoCoolPlan(this.solver);
      this.hasSculpted = true;
      this.solver.warmup(36);
      this.renderer.plumes.reset(this.solver);
      // Automatically engage split-screen so user sees immediate before/after wipe!
      if (!this.renderer.options.splitMode) {
        this._setSplitMode(true);
      }
      if (this.routeEnabled) {
        this._recomputeRoutes();
      }
      this._invalidateDiurnal(false);
      this._updateKPIs();
    });

    document.getElementById('btn-coolpath').addEventListener('click', () => {
      this._setRouteMode(!this.routeEnabled);
    });

    document.getElementById('btn-close-route').addEventListener('click', () => {
      this._setRouteMode(false);
    });

    document.getElementById('btn-place-a').addEventListener('click', () => {
      this._setRoutePlaceTarget(this.routePlaceTarget === 'a' ? null : 'a');
    });

    document.getElementById('btn-place-b').addEventListener('click', () => {
      this._setRoutePlaceTarget(this.routePlaceTarget === 'b' ? null : 'b');
    });

    document.getElementById('btn-swap-ab').addEventListener('click', () => {
      if (this.routeStart && this.routeEnd) {
        const tmp = this.routeStart;
        this.routeStart = this.routeEnd;
        this.routeEnd = tmp;
        this._recomputeRoutes();
      }
    });

    document.getElementById('btn-split').addEventListener('click', () => {
      this._setSplitMode(!this.renderer.options.splitMode);
    });

    // Urban Cooling ROI & Budget Optimizer controls (M12)
    document.getElementById('btn-roi').addEventListener('click', () => {
      this._setRoiOpen(!this.roiOpen);
    });
    document.getElementById('btn-close-roi').addEventListener('click', () => {
      this._setRoiOpen(false);
    });

    const syncBudgetUI = (usd) => {
      this.roiBudgetUSD = clamp(Math.round(usd / 5000) * 5000, 50000, 1200000);
      const slider = document.getElementById('roi-budget-slider');
      const valEl = document.getElementById('roi-budget-val');
      if (slider) slider.value = String(this.roiBudgetUSD);
      if (valEl) valEl.textContent = formatCurrencyCompact(this.roiBudgetUSD);
      document.querySelectorAll('.roi-chip-btn').forEach((chip) => {
        chip.classList.toggle('active', Number(chip.dataset.budget) === this.roiBudgetUSD);
      });
    };
    this._syncBudgetUI = syncBudgetUI;

    const budgetSlider = document.getElementById('roi-budget-slider');
    if (budgetSlider) {
      budgetSlider.addEventListener('input', () => {
        syncBudgetUI(parseInt(budgetSlider.value, 10));
      });
    }
    document.querySelectorAll('.roi-chip-btn').forEach((chip) => {
      chip.addEventListener('click', () => {
        syncBudgetUI(Number(chip.dataset.budget));
      });
    });

    document.getElementById('btn-optimize-budget').addEventListener('click', () => {
      this._runBudgetOptimizer();
    });

    // Guided Urban-Cooling Missions & Scored Scenarios controls (M19)
    const btnMissions = document.getElementById('btn-missions');
    if (btnMissions) {
      btnMissions.addEventListener('click', () => {
        this._setMissionsOpen(!this.missionsOpen);
      });
    }
    const btnCloseMissions = document.getElementById('btn-close-missions');
    if (btnCloseMissions) {
      btnCloseMissions.addEventListener('click', () => {
        this._setMissionsOpen(false);
      });
    }
    const btnLaunchMission = document.getElementById('btn-launch-mission');
    if (btnLaunchMission) {
      btnLaunchMission.addEventListener('click', () => {
        this.launchMission(this.selectedMissionId);
      });
    }
    const btnResetMission = document.getElementById('btn-reset-mission');
    if (btnResetMission) {
      btnResetMission.addEventListener('click', () => {
        this.launchMission(this.activeMissionId || this.selectedMissionId);
      });
    }
    const btnMissionHint = document.getElementById('btn-mission-hint');
    if (btnMissionHint) {
      btnMissionHint.addEventListener('click', () => {
        this.missionHintVisible = !this.missionHintVisible;
        btnMissionHint.classList.toggle('active', this.missionHintVisible);
        btnMissionHint.setAttribute('aria-expanded', String(this.missionHintVisible));
        this._renderMissionHint();
      });
    }

    document.getElementById('btn-unit').addEventListener('click', () => {
      this.unit = this.unit === 'C' ? 'F' : 'C';
      this.renderer.options.unit = this.unit;
      document.getElementById('btn-unit').textContent = `°${this.unit}`;
      this._updateLegend(true);
      this._updateKPIs();
      if (this.routeEnabled) {
        this._updateRoutePillUI();
      }
      if (this.diurnalOpen) {
        this._updateDiurnalKPIs();
        this._updateDiurnalHourReadout();
        this._renderDiurnalChart();
      }
      if (this.sliceOpen) {
        this._updateSliceKPIs();
        this._updateSliceProbeReadout();
        this._renderCanyonSlice();
      }
    });

    document.getElementById('btn-reset').addEventListener('click', () => {
      if (this.customLoadedLayout) {
        this._applyImportedCity(
          {
            ok: true,
            kind: this.customLoadedLayout.kind,
            layout: this.customLoadedLayout.layout,
            baseline: null,
            route: this.customLoadedLayout.route,
            stats: this.customLoadedLayout.stats,
            geoMeta: this.customLoadedLayout.geoMeta,
          },
          { statusText: `Reset ${this.customLoadedLayout.layout.name} to imported baseline.`, resetScenario: true }
        );
      } else {
        this.loadPreset(this.currentPresetId, { resetScenario: true });
      }
    });

    document.getElementById('btn-undo').addEventListener('click', () => this.undo());

    // City Blueprint & GeoJSON Footprint I/O controls (M14)
    const toggleBlueprint = () => this._setBlueprintOpen(!this.blueprintOpen);
    const btnBpDock = document.getElementById('btn-blueprint-io');
    const btnBpMobile = document.getElementById('btn-blueprint-mobile');
    if (btnBpDock) btnBpDock.addEventListener('click', toggleBlueprint);
    if (btnBpMobile) btnBpMobile.addEventListener('click', toggleBlueprint);
    const btnCloseBp = document.getElementById('btn-close-blueprint');
    if (btnCloseBp) btnCloseBp.addEventListener('click', () => this._setBlueprintOpen(false));

    // High-Resolution Architectural Poster & Engineering Report Exporter controls (M20)
    const btnPosterDock = document.getElementById('btn-poster-dock');
    if (btnPosterDock) btnPosterDock.addEventListener('click', () => this._setPosterOpen(!this.posterOpen));
    const btnPosterFromBp = document.getElementById('btn-open-poster-from-bp');
    if (btnPosterFromBp) btnPosterFromBp.addEventListener('click', () => this._setPosterOpen(true));
    const btnClosePoster = document.getElementById('btn-close-poster');
    if (btnClosePoster) btnClosePoster.addEventListener('click', () => this._setPosterOpen(false));
    const posterBackdrop = document.getElementById('poster-modal-backdrop');
    if (posterBackdrop) {
      posterBackdrop.addEventListener('click', (ev) => {
        if (ev.target === posterBackdrop) this._setPosterOpen(false);
      });
    }
    document.querySelectorAll('#poster-theme-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.posterTheme = btn.dataset.theme === 'print' ? 'print' : 'dark';
        this._syncPosterControlsUI();
        if (this.posterOpen) this._refreshPosterPreview();
      });
    });
    document.querySelectorAll('#poster-layer-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lyr = btn.dataset.posterLayer;
        this.posterLayer = lyr === 'aqi' ? 'aqi' : lyr === 'humidity' ? 'humidity' : 'utci';
        this._syncPosterControlsUI();
        if (this.posterOpen) this._refreshPosterPreview();
      });
    });
    const btnDlSvg = document.getElementById('btn-dl-poster-svg');
    if (btnDlSvg) btnDlSvg.addEventListener('click', () => this._downloadPosterSvg());
    const btnDlPng = document.getElementById('btn-dl-poster-png');
    if (btnDlPng) btnDlPng.addEventListener('click', () => this._downloadPosterPng());
    const btnDlMd = document.getElementById('btn-dl-poster-md');
    if (btnDlMd) btnDlMd.addEventListener('click', () => this._downloadPosterMarkdown());
    const btnCopyMd = document.getElementById('btn-copy-poster-md');
    if (btnCopyMd) btnCopyMd.addEventListener('click', () => this._copyPosterMarkdown());

    // 2D Vertical Canyon Slice Inspector controls (M15)
    const toggleSlice = () => this._setSliceOpen(!this.sliceOpen);
    const btnSliceDock = document.getElementById('btn-canyon-slice');
    const btnSliceMob = document.getElementById('btn-slice-mobile');
    if (btnSliceDock) btnSliceDock.addEventListener('click', toggleSlice);
    if (btnSliceMob) btnSliceMob.addEventListener('click', toggleSlice);
    const btnCloseSlice = document.getElementById('btn-close-slice');
    if (btnCloseSlice) btnCloseSlice.addEventListener('click', () => this._setSliceOpen(false));

    document.querySelectorAll('#slice-axis-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextAxis = btn.dataset.axis === 'y' ? 'y' : 'x';
        this._setSliceAxis(nextAxis);
      });
    });

    const sliceSlider = document.getElementById('slice-pos-slider');
    if (sliceSlider) {
      sliceSlider.addEventListener('input', () => {
        this._setSliceIndex(parseInt(sliceSlider.value, 10));
      });
    }

    const bindSliceChip = (id, prop) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', () => {
        this[prop] = !this[prop];
        el.classList.toggle('active', this[prop]);
        if (this.sliceOpen) this._renderCanyonSlice();
      });
    };
    bindSliceChip('slice-tog-vectors', 'sliceShowVectors');
    bindSliceChip('slice-tog-vortex', 'sliceShowVortex');
    bindSliceChip('slice-tog-sun', 'sliceShowSunRays');

    const sliceCanvas = document.getElementById('slice-canvas');
    if (sliceCanvas) {
      sliceCanvas.addEventListener('pointermove', (ev) => {
        const hit = this._probeFromSlicePointer(ev);
        this.sliceHover = hit;
        this._updateSliceProbeReadout();
        if (this.sliceOpen) this._renderCanyonSlice();
      });
      sliceCanvas.addEventListener('pointerleave', () => {
        if (this.sliceHover !== null) {
          this.sliceHover = null;
          this._updateSliceProbeReadout();
          if (this.sliceOpen) this._renderCanyonSlice();
        }
      });
    }

    const btnExpJson = document.getElementById('btn-export-json');
    if (btnExpJson) btnExpJson.addEventListener('click', () => this._downloadBlueprintJSON());
    const btnExpGeo = document.getElementById('btn-export-geojson');
    if (btnExpGeo) btnExpGeo.addEventListener('click', () => this._downloadGeoJSON());

    const fileInput = document.getElementById('bp-file-input');
    const pickBtn = document.getElementById('btn-pick-blueprint');
    const dropzone = document.getElementById('bp-dropzone');
    const openPicker = () => {
      if (fileInput) {
        fileInput.value = '';
        fileInput.click();
      }
    };
    if (pickBtn) {
      pickBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openPicker();
      });
    }
    if (dropzone) {
      dropzone.addEventListener('click', () => openPicker());
      dropzone.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openPicker();
        }
      });
      const setDragState = (active) => dropzone.classList.toggle('drag-over', active);
      dropzone.addEventListener('dragenter', (ev) => {
        ev.preventDefault();
        setDragState(true);
      });
      dropzone.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        setDragState(true);
      });
      dropzone.addEventListener('dragleave', (ev) => {
        if (!dropzone.contains(ev.relatedTarget)) setDragState(false);
      });
      dropzone.addEventListener('drop', (ev) => {
        ev.preventDefault();
        setDragState(false);
        const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (file) this._handleBlueprintFile(file);
      });
    }
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files && fileInput.files[0];
        if (file) this._handleBlueprintFile(file);
      });
    }

    // Collapsible side panels (mutually exclusive on mobile <768px so panels never collide)
    const setPanelCollapsed = (panelId, btnId, collapsed) => {
      const panel = document.getElementById(panelId);
      const btn = document.getElementById(btnId);
      panel.classList.toggle('collapsed', collapsed);
      btn.textContent = collapsed ? '▸' : '▾';
    };
    this._setPanelCollapsed = setPanelCollapsed;

    document.getElementById('btn-collapse-sculptor').addEventListener('click', () => {
      const panel = document.getElementById('sculptor-dock');
      const nextCollapsed = !panel.classList.contains('collapsed');
      setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', nextCollapsed);
      if (!nextCollapsed && window.innerWidth < 768) {
        setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', true);
        if (this.roiOpen) this._setRoiOpen(false);
        if (this.diurnalOpen) this._setDiurnalOpen(false);
        if (this.blueprintOpen) this._setBlueprintOpen(false);
        if (this.sliceOpen) this._setSliceOpen(false);
        if (this.missionsOpen) this._setMissionsOpen(false);
      }
    });

    document.getElementById('btn-collapse-atmo').addEventListener('click', () => {
      const panel = document.getElementById('atmo-panel');
      const nextCollapsed = !panel.classList.contains('collapsed');
      setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', nextCollapsed);
      if (!nextCollapsed && window.innerWidth < 768) {
        setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', true);
        if (this.roiOpen) this._setRoiOpen(false);
        if (this.diurnalOpen) this._setDiurnalOpen(false);
        if (this.blueprintOpen) this._setBlueprintOpen(false);
        if (this.sliceOpen) this._setSliceOpen(false);
        if (this.missionsOpen) this._setMissionsOpen(false);
      }
    });

    // Wind speed slider
    const windSlider = document.getElementById('wind-speed-slider');
    windSlider.addEventListener('input', () => {
      const spd = parseFloat(windSlider.value);
      this.solver.setEnvironment({ windSpeedMs: spd });
      this.baselineSolver.setEnvironment({ windSpeedMs: spd });
      document.getElementById('wind-speed-val').textContent = `${spd.toFixed(1)} m/s`;
    });
    windSlider.addEventListener('change', () => {
      this._invalidateDiurnal(true);
    });

    // Interactive Compass Wind Rose SVG drag
    const windRose = document.getElementById('wind-rose');
    let draggingWind = false;
    const updateWindFromPointer = (ev) => {
      const rect = windRose.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const dx = ev.clientX - cx;
      const dy = ev.clientY - cy;
      // Meteorological direction = direction wind comes FROM (0° = North/top, 90° = East/right)
      let deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      deg = Math.round(deg);
      this._setWindDir(deg);
    };
    windRose.addEventListener('pointerdown', (ev) => {
      draggingWind = true;
      windRose.setPointerCapture(ev.pointerId);
      updateWindFromPointer(ev);
    });
    windRose.addEventListener('pointermove', (ev) => {
      if (draggingWind) updateWindFromPointer(ev);
    });
    windRose.addEventListener('pointerup', () => {
      if (draggingWind) {
        draggingWind = false;
        this._invalidateDiurnal(true);
      }
    });

    // Camera tilt slider & presets
    const tiltSlider = document.getElementById('tilt-slider');
    tiltSlider.addEventListener('input', () => {
      const t = parseFloat(tiltSlider.value);
      this.renderer.camera.targetTilt = t;
      this._syncCameraTiltButtons(t);
    });

    document.getElementById('btn-cam-iso').addEventListener('click', () => {
      this.renderer.camera.targetTilt = 0.54;
      tiltSlider.value = '0.54';
      this._syncCameraTiltButtons(0.54);
    });
    document.getElementById('btn-cam-plan').addEventListener('click', () => {
      this.renderer.camera.targetTilt = 1.0;
      tiltSlider.value = '1.0';
      this._syncCameraTiltButtons(1.0);
    });
    document.getElementById('btn-cam-rot').addEventListener('click', () => {
      this.renderer.camera.targetYaw += Math.PI * 0.5;
    });
    document.getElementById('btn-cam-reset').addEventListener('click', () => {
      this.renderer.resetCamera();
      tiltSlider.value = '0.54';
      this._syncCameraTiltButtons(0.54);
    });

    // Calendar Day-of-Year scrubber & steppers (M11)
    const doySlider = document.getElementById('doy-slider');
    if (doySlider) {
      doySlider.addEventListener('input', () => {
        this._setDayOfYear(parseInt(doySlider.value, 10));
      });
    }
    const btnDoyPrev = document.getElementById('btn-doy-prev');
    if (btnDoyPrev) {
      btnDoyPrev.addEventListener('click', () => {
        this._setDayOfYear(this.solver.dayOfYear - 15);
      });
    }
    const btnDoyNext = document.getElementById('btn-doy-next');
    if (btnDoyNext) {
      btnDoyNext.addEventListener('click', () => {
        this._setDayOfYear(this.solver.dayOfYear + 15);
      });
    }

    // 24-hour diurnal timeline scrubber & Play/Pause
    const solarSlider = document.getElementById('solar-slider');
    solarSlider.addEventListener('input', () => {
      const h = parseFloat(solarSlider.value);
      this._setSolarHour(h);
    });

    document.getElementById('btn-play').addEventListener('click', () => {
      this._setDiurnalPlaying(!this.diurnalPlaying);
    });

    // 24-Hour Diurnal Thermal Profile drawer & interactive chart controls (M13)
    const btnDiurnal = document.getElementById('btn-diurnal-profile');
    if (btnDiurnal) {
      btnDiurnal.addEventListener('click', () => {
        this._setDiurnalOpen(!this.diurnalOpen);
      });
    }
    const btnCloseDiurnal = document.getElementById('btn-close-diurnal');
    if (btnCloseDiurnal) {
      btnCloseDiurnal.addEventListener('click', () => {
        this._setDiurnalOpen(false);
      });
    }
    document.querySelectorAll('#diurnal-metric-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.diurnalMetric = btn.dataset.metric === 'peak' ? 'peak' : 'mean';
        document.querySelectorAll('#diurnal-metric-group .seg-btn').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        this._updateDiurnalHourReadout();
        this._renderDiurnalChart();
      });
    });

    const diurnalCanvas = document.getElementById('diurnal-canvas');
    if (diurnalCanvas) {
      const jumpToPointerHour = (ev) => {
        const hit = this._hourFromDiurnalPointer(ev);
        if (!hit) return;
        this.diurnalHoverHour = hit.hourIdx;
        document.getElementById('solar-slider').value = hit.hourIdx.toFixed(2);
        this._setSolarHour(hit.hourIdx);
      };
      diurnalCanvas.addEventListener('pointerdown', (ev) => {
        this._diurnalScrubbing = true;
        diurnalCanvas.setPointerCapture(ev.pointerId);
        jumpToPointerHour(ev);
      });
      diurnalCanvas.addEventListener('pointermove', (ev) => {
        const hit = this._hourFromDiurnalPointer(ev);
        if (this._diurnalScrubbing) {
          jumpToPointerHour(ev);
          return;
        }
        const nextHover = hit ? hit.hourIdx : null;
        if (nextHover !== this.diurnalHoverHour) {
          this.diurnalHoverHour = nextHover;
          this._updateDiurnalHourReadout();
          this._renderDiurnalChart();
        }
      });
      diurnalCanvas.addEventListener('pointerup', () => {
        this._diurnalScrubbing = false;
      });
      diurnalCanvas.addEventListener('pointerleave', () => {
        this._diurnalScrubbing = false;
        if (this.diurnalHoverHour !== null) {
          this.diurnalHoverHour = null;
          this._updateDiurnalHourReadout();
          this._renderDiurnalChart();
        }
      });
    }

    // Canvas pointer interactions (Paint, Split Divider Drag, Orbit, Pan, Zoom, Micro-Probe)
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('pointerdown', (ev) => {
      this.canvas.setPointerCapture(ev.pointerId);
      this.lastPointer = { x: ev.clientX, y: ev.clientY };

      // Check split-screen divider drag handle first
      if (this.renderer.options.splitMode) {
        const splitX = this.renderer.width * this.renderer.options.splitRatio;
        if (Math.abs(ev.clientX - splitX) < 22) {
          this.isDraggingSplit = true;
          this.canvas.classList.add('is-dragging-split');
          return;
        }
      }

      if (ev.button === 2 || (ev.button === 0 && ev.altKey)) {
        this.isOrbiting = true;
        this.canvas.classList.add('is-dragging-cam');
        return;
      }
      if (ev.button === 1 || (ev.button === 0 && ev.shiftKey)) {
        this.isPanning = true;
        this.canvas.classList.add('is-dragging-cam');
        return;
      }

      if (ev.button === 0 && this.routeEnabled) {
        const hitPin = this.renderer.hitTestRoutePin(ev.clientX, ev.clientY, 24);
        if (hitPin) {
          this.draggingPin = hitPin;
          this.renderer.draggingPin = hitPin;
          this._setRoutePlaceTarget(null);
          this.canvas.classList.add('is-grabbing-pin');
          return;
        }
        if (this.routePlaceTarget) {
          const cell = this.renderer.screenToGrid(ev.clientX, ev.clientY, this.solver.nx, this.solver.ny);
          if (cell.inBounds) {
            const snapped = snapToNearestWalkable(this.solver, cell.ix, cell.iy);
            if (snapped) {
              if (this.routePlaceTarget === 'a') this.routeStart = snapped;
              else this.routeEnd = snapped;
              this._setRoutePlaceTarget(null);
              this._recomputeRoutes();
            }
          }
          return;
        }
      }

      if (ev.button === 0 && this.activeBrush !== 'probe') {
        const cell = this.renderer.screenToGrid(ev.clientX, ev.clientY, this.solver.nx, this.solver.ny);
        if (cell.inBounds) {
          this._pushUndo();
          this.isPainting = true;
          this.lastPaintCell = { ix: cell.ix, iy: cell.iy };
          this._paintAt(cell.ix, cell.iy);
        }
      }
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      this.isPointerOverCanvas = true;
      this.hoverScreen = { x: ev.clientX, y: ev.clientY };
      const dx = ev.clientX - this.lastPointer.x;
      const dy = ev.clientY - this.lastPointer.y;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };

      if (this.isDraggingSplit) {
        this.renderer.options.splitRatio = clamp(ev.clientX / this.renderer.width, 0.12, 0.88);
        return;
      }

      if (this.isOrbiting) {
        this.renderer.camera.targetYaw += dx * 0.008;
        this.renderer.camera.targetTilt = clamp(this.renderer.camera.targetTilt + dy * 0.003, 0.38, 1.0);
        tiltSlider.value = this.renderer.camera.targetTilt.toFixed(2);
        this._syncCameraTiltButtons(this.renderer.camera.targetTilt);
        return;
      }

      if (this.isPanning) {
        this.renderer.camera.panX += dx;
        this.renderer.camera.panY += dy;
        return;
      }

      const cell = this.renderer.screenToGrid(ev.clientX, ev.clientY, this.solver.nx, this.solver.ny);
      this.renderer.hoverCell = cell;

      if (this.draggingPin) {
        if (cell.inBounds) {
          const snapped = snapToNearestWalkable(this.solver, cell.ix, cell.iy);
          if (snapped) {
            if (this.draggingPin === 'a') this.routeStart = snapped;
            else this.routeEnd = snapped;
            this._recomputeRoutes();
          }
        }
        document.getElementById('micro-probe').classList.remove('visible');
        return;
      }

      if (this.isPainting && cell.inBounds) {
        this._paintLine(this.lastPaintCell.ix, this.lastPaintCell.iy, cell.ix, cell.iy);
        this.lastPaintCell = { ix: cell.ix, iy: cell.iy };
      }

      // Update cursor hover state near split divider or draggable A/B route pins
      if (this.renderer.options.splitMode) {
        const splitX = this.renderer.width * this.renderer.options.splitRatio;
        this.canvas.classList.toggle('is-dragging-split', Math.abs(ev.clientX - splitX) < 18);
      } else {
        this.canvas.classList.remove('is-dragging-split');
      }

      if (this.routeEnabled && !this.isPainting) {
        const hitPin = this.renderer.hitTestRoutePin(ev.clientX, ev.clientY, 24);
        this.renderer.hoveredPin = hitPin;
        this.canvas.classList.toggle('is-hovering-pin', Boolean(hitPin));
      } else {
        this.renderer.hoveredPin = null;
        this.canvas.classList.remove('is-hovering-pin');
      }

      this._updateMicroProbe();
    });

    this.canvas.addEventListener('pointerup', () => {
      const wasPainting = this.isPainting;
      this.isPainting = false;
      this.lastPaintCell = null;
      this.isOrbiting = false;
      this.isPanning = false;
      this.isDraggingSplit = false;
      this.draggingPin = null;
      this.renderer.draggingPin = null;
      this.canvas.classList.remove('is-dragging-cam');
      this.canvas.classList.remove('is-dragging-split');
      this.canvas.classList.remove('is-grabbing-pin');
      if (wasPainting && this._diurnalDirty && this.diurnalOpen) {
        this._refreshDiurnalProfile();
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.isPointerOverCanvas = false;
      this.renderer.hoverCell = null;
      this.renderer.hoveredPin = null;
      this.canvas.classList.remove('is-hovering-pin');
      document.getElementById('micro-probe').classList.remove('visible');
    });

    this.canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY > 0 ? 0.92 : 1.08;
        this.renderer.camera.targetZoom = clamp(this.renderer.camera.targetZoom * factor, 0.62, 2.5);
      },
      { passive: false }
    );

    // Keyboard shortcuts
    window.addEventListener('keydown', (ev) => {
      if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        this.undo();
        return;
      }
      if (ev.key === 'Escape') {
        if (this.posterOpen) {
          this._setPosterOpen(false);
          return;
        }
        if (this.routePlaceTarget) {
          this._setRoutePlaceTarget(null);
          return;
        }
        if (this.blueprintOpen) {
          this._setBlueprintOpen(false);
          return;
        }
        if (this.sliceOpen) {
          this._setSliceOpen(false);
          return;
        }
        if (this.diurnalOpen) {
          this._setDiurnalOpen(false);
          return;
        }
        if (this.missionsOpen) {
          this._setMissionsOpen(false);
          return;
        }
        if (this.roiOpen) {
          this._setRoiOpen(false);
          return;
        }
      }
      if (ev.key >= '1' && ev.key <= '8') {
        const b = BRUSHES[Number(ev.key) - 1];
        if (b) this.selectBrush(b.id);
      } else if (ev.code === 'Space') {
        ev.preventDefault();
        this._setDiurnalPlaying(!this.diurnalPlaying);
      } else if (ev.key.toLowerCase() === 's') {
        this._setSplitMode(!this.renderer.options.splitMode);
      } else if (ev.key.toLowerCase() === 'r') {
        this._setRouteMode(!this.routeEnabled);
      } else if (ev.key.toLowerCase() === 'b') {
        this._setRoiOpen(!this.roiOpen);
      } else if (ev.key.toLowerCase() === 'm') {
        this._setMissionsOpen(!this.missionsOpen);
      } else if (ev.key.toLowerCase() === 'd') {
        this._setDiurnalOpen(!this.diurnalOpen);
      } else if (ev.key.toLowerCase() === 'i') {
        this._setBlueprintOpen(!this.blueprintOpen);
      } else if (ev.key.toLowerCase() === 'p') {
        this._setPosterOpen(!this.posterOpen);
      } else if (ev.key.toLowerCase() === 'c') {
        this._setSliceOpen(!this.sliceOpen);
      } else if (ev.key.toLowerCase() === 'g') {
        this._setEngineMode(this.solver.isGpuActive() ? 'cpu' : 'gpu');
      } else if (ev.key.toLowerCase() === 'a') {
        this._setLayer(this.renderer.options.layer === 'aqi' ? 'utci' : 'aqi');
      } else if (ev.key.toLowerCase() === 'h') {
        this._setLayer(this.renderer.options.layer === 'humidity' ? 'utci' : 'humidity');
      } else if (ev.key.toLowerCase() === 'q') {
        this.renderer.camera.targetYaw -= 0.35;
      } else if (ev.key.toLowerCase() === 'e') {
        this.renderer.camera.targetYaw += 0.35;
      }
    });
  }

  _handleResize() {
    this.renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    const isMobile = window.innerWidth < 768;
    if (this._lastIsMobile !== isMobile && this._setPanelCollapsed) {
      this._lastIsMobile = isMobile;
      this._setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', isMobile);
      this._setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', isMobile);
      if (isMobile && this.roiOpen) {
        this._setRoiOpen(false);
      }
      if (isMobile && this.missionsOpen) {
        this._setMissionsOpen(false);
      }
      if (isMobile && this.diurnalOpen) {
        this._setDiurnalOpen(false);
      }
      if (isMobile && this.blueprintOpen) {
        this._setBlueprintOpen(false);
      }
      if (isMobile && this.sliceOpen) {
        this._setSliceOpen(false);
      }
    }
    if (this.diurnalOpen) {
      this._renderDiurnalChart();
    }
    if (this.sliceOpen) {
      this._renderCanyonSlice();
    }
  }

  loadPreset(presetId, { resetScenario = false } = {}) {
    this.activeMissionId = null;
    this.activeMissionEval = null;
    this.renderer.missionZone = null;
    this.currentPresetId = presetId;
    this.customLoadedLayout = null;
    this.activeSampleId = null;
    if (resetScenario) {
      this.climateScenario = 'summer';
    }
    const preset = getPresetById(presetId);
    const presetLons = { phoenix: -112.074, manhattan: -73.984, mediterranean: -5.993, tokyo: 139.767 };
    this.currentCityMeta = {
      id: preset.id,
      name: preset.name,
      shortName: preset.shortName,
      tagline: preset.tagline,
      palette: preset.palette,
      originLon: presetLons[preset.id] ?? 0.0,
    };

    this.solver.loadLayout(preset);
    if (this.climateScenario !== 'summer') {
      this.solver.setClimateScenario(this.climateScenario, { resetFlow: true });
    }
    this.solver.warmup(84);

    // Clone warmed state cleanly into baselineSolver so Baseline vs Sculpted starts identically
    this.baselineSolver.loadLayout(preset);
    if (this.climateScenario !== 'summer') {
      this.baselineSolver.setClimateScenario(this.climateScenario, { resetFlow: true });
    }
    this._copySolverFields(this.solver, this.baselineSolver);

    this.renderer.setPalette(preset.palette);
    const activeAlt = this.renderer.options.altitude || 'street';
    this.renderer.streamlines.reset(this.solver, activeAlt);
    this.renderer.baselineStreamlines.reset(this.baselineSolver, activeAlt);
    this.renderer.plumes.reset(this.solver);
    this.renderer.baselinePlumes.reset(this.baselineSolver);
    this.renderer.aqiWisps.reset(this.solver);
    this.renderer.baselineAqiWisps.reset(this.baselineSolver);
    this.renderer.mistWisps.reset(this.solver);
    this.renderer.baselineMistWisps.reset(this.baselineSolver);

    this.undoStack = [];
    this.hasSculpted = false;

    // Reset Cool Path A/B endpoints to scenic preset defaults
    const defRoute = getDefaultRouteEndpoints(presetId, this.solver);
    this.routeStart = defRoute.start;
    this.routeEnd = defRoute.end;
    this._setRoutePlaceTarget(null);

    // Sync HUD controls to preset + active seasonal climate environment
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === presetId);
    });
    document.querySelectorAll('.bp-sample-card').forEach((card) => {
      card.classList.remove('active');
    });
    document.getElementById('wind-speed-slider').value = this.solver.windSpeedMs.toFixed(1);
    document.getElementById('wind-speed-val').textContent = `${this.solver.windSpeedMs.toFixed(1)} m/s`;
    this._updateWindRoseUI(this.solver.windDirDeg);
    document.getElementById('solar-slider').value = this.solver.solarHour.toFixed(2);
    this._syncTrafficUI();
    this._syncHumidityUI();
    this._updateClimateUI();
    this._updateSolarTelemetryUI();
    this._updateBlueprintMeta();
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    this._invalidateDiurnal(true);
    this._updateKPIs();
    this._updateLegend(true);
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  setClimateScenario(scenarioId) {
    this.climateScenario = scenarioId;
    this.solver.setClimateScenario(scenarioId);
    this.baselineSolver.setClimateScenario(scenarioId);

    this.solver.warmup(54);
    if (this.hasSculpted || this.renderer.options.splitMode) {
      this.baselineSolver.warmup(54);
    } else {
      this._copySolverFields(this.solver, this.baselineSolver);
    }

    const activeAlt = this.renderer.options.altitude || 'street';
    this.renderer.streamlines.reset(this.solver, activeAlt);
    this.renderer.baselineStreamlines.reset(this.baselineSolver, activeAlt);
    this.renderer.plumes.reset(this.solver);
    this.renderer.baselinePlumes.reset(this.baselineSolver);
    this.renderer.aqiWisps.reset(this.solver);
    this.renderer.baselineAqiWisps.reset(this.baselineSolver);
    this.renderer.mistWisps.reset(this.solver);
    this.renderer.baselineMistWisps.reset(this.baselineSolver);

    document.getElementById('wind-speed-slider').value = this.solver.windSpeedMs.toFixed(1);
    document.getElementById('wind-speed-val').textContent = `${this.solver.windSpeedMs.toFixed(1)} m/s`;
    this._syncHumidityUI();
    this._updateClimateUI();
    this._updateSolarTelemetryUI();
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    this._invalidateDiurnal(true);
    this._updateKPIs();
    this._updateLegend(true);
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  _setDayOfYear(rawDoy) {
    const wrapped = (((Math.round(rawDoy) - 1) % 365) + 365) % 365 + 1;
    this.solver.setEnvironment({ dayOfYear: wrapped });
    this.baselineSolver.setEnvironment({ dayOfYear: wrapped });
    this.solver.updateGeometryAndSolar();
    this.baselineSolver.updateGeometryAndSolar();
    this.solver._stepThermal(0.45);
    this.baselineSolver._stepThermal(0.45);
    this._updateClimateUI();
    this._updateSolarTelemetryUI();
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    this._invalidateDiurnal(true);
    this._updateKPIs();
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  _updateClimateUI() {
    document.querySelectorAll('.climate-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scenario === this.climateScenario);
    });
    const doy = Math.round(this.solver.dayOfYear);
    const doyDateEl = document.getElementById('doy-date');
    const doyNumEl = document.getElementById('doy-num');
    const doySlider = document.getElementById('doy-slider');
    if (doyDateEl) doyDateEl.textContent = formatDayOfYear(doy);
    if (doyNumEl) doyNumEl.textContent = ` · D${doy}`;
    if (doySlider) doySlider.value = String(doy);
  }

  _setLayer(layerId) {
    const nextLayer = layerId || 'utci';
    this.renderer.options.layer = nextLayer;
    document.querySelectorAll('#layer-group .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.layer === nextLayer);
    });
    if (nextLayer === 'aqi') {
      this.renderer.aqiWisps.reset(this.solver);
      this.renderer.baselineAqiWisps.reset(this.baselineSolver);
    } else if (nextLayer === 'humidity') {
      this.renderer.mistWisps.reset(this.solver);
      this.renderer.baselineMistWisps.reset(this.baselineSolver);
    }
    this._updateLegend(true);
    this._updateKPIs();
    if (this.isPointerOverCanvas) {
      this._updateMicroProbe();
    }
  }

  _setTrafficLevel(level) {
    const normalized = this.solver.setTrafficLevel(level);
    this.baselineSolver.setTrafficLevel(normalized);
    // Run a brief burst of coupled AQ steps so switching Calm / Rush / Peak gives immediate visual clarity
    for (let i = 0; i < 16; i++) {
      stepAirQuality(this.solver, 1.1);
      stepAirQuality(this.baselineSolver, 1.1);
    }
    this._syncTrafficUI();
    if (this.renderer.options.layer === 'aqi') {
      this.renderer.aqiWisps.reset(this.solver);
      this.renderer.baselineAqiWisps.reset(this.baselineSolver);
    }
    this._updateKPIs();
    this._updateLegend(true);
    if (this.isPointerOverCanvas) {
      this._updateMicroProbe();
    }
  }

  _syncTrafficUI() {
    const cur = this.solver.trafficLevel || 'rush';
    document.querySelectorAll('#traffic-group .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.traffic === cur);
    });
  }

  _setAmbientHumidity(rhPct) {
    const clamped = this.solver.setAmbientHumidity(rhPct, { updateBaseClimate: true });
    this.baselineSolver.setAmbientHumidity(clamped, { updateBaseClimate: true });
    // Brief coupled moisture + latent heat burst so humidity plumes & UTCI respond live
    for (let i = 0; i < 14; i++) {
      stepHumidity(this.solver, 1.1);
      this.solver._stepThermal(0.32);
      stepHumidity(this.baselineSolver, 1.1);
      this.baselineSolver._stepThermal(0.32);
    }
    this._syncHumidityUI();
    if (this.renderer.options.layer === 'humidity') {
      this.renderer.mistWisps.reset(this.solver);
      this.renderer.baselineMistWisps.reset(this.baselineSolver);
    }
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    this._invalidateDiurnal(true);
    this._updateKPIs();
    this._updateLegend(true);
    if (this.isPointerOverCanvas) {
      this._updateMicroProbe();
    }
  }

  _syncHumidityUI() {
    const rh = Math.round(clamp(this.solver.humidityPct ?? 35, 10, 95));
    const slider = document.getElementById('humidity-slider');
    if (slider) slider.value = String(rh);
    document.querySelectorAll('#humidity-preset-group .seg-btn').forEach((btn) => {
      const target = Number(btn.dataset.rh);
      btn.classList.toggle('active', Math.abs(rh - target) <= 6);
    });
  }

  _copySolverFields(src, dst) {
    dst.f.set(src.f);
    dst.fNext.set(src.fNext);
    dst.rho.set(src.rho);
    dst.uxLat.set(src.uxLat);
    dst.uyLat.set(src.uyLat);
    dst.uPhys.set(src.uPhys);
    dst.vPhys.set(src.vPhys);
    dst.speed.set(src.speed);
    dst.vorticity.set(src.vorticity);
    dst.uMid.set(src.uMid);
    dst.vMid.set(src.vMid);
    dst.speedMid.set(src.speedMid);
    dst.uRoof.set(src.uRoof);
    dst.vRoof.set(src.vRoof);
    dst.speedRoof.set(src.speedRoof);
    dst.wVel.set(src.wVel);
    dst.wVelNext.set(src.wVelNext);
    dst.buoyancy.set(src.buoyancy);
    dst.downdraft.set(src.downdraft);
    dst.windProfile = src.windProfile ? { ...src.windProfile } : null;
    dst.svf.set(src.svf);
    dst.shadow.set(src.shadow);
    dst.airTemp.set(src.airTemp);
    dst.airTempNext.set(src.airTempNext);
    dst.surfaceTemp.set(src.surfaceTemp);
    dst.mrt.set(src.mrt);
    dst.utci.set(src.utci);
    dst.specificHumidity.set(src.specificHumidity);
    dst.specificHumidityNext.set(src.specificHumidityNext);
    dst.relHumidity.set(src.relHumidity);
    dst.dewPoint.set(src.dewPoint);
    dst.wetBulb.set(src.wetBulb);
    dst.latentCoolingRate.set(src.latentCoolingRate);
    dst.evapFlux.set(src.evapFlux);
    dst.pm25.set(src.pm25);
    dst.pm25Next.set(src.pm25Next);
    dst.nox.set(src.nox);
    dst.noxNext.set(src.noxNext);
    dst.aqi.set(src.aqi);
    dst.trafficEmission.set(src.trafficEmission);
    dst.trafficLevel = src.trafficLevel;
    dst.presetId = src.presetId;
    dst.solarPos = { ...src.solarPos };
    dst.ambientTempC = src.ambientTempC;
    dst.climateScenario = src.climateScenario;
    dst.thermalStorageC = src.thermalStorageC;
    dst.skyCoolingMul = src.skyCoolingMul;
    dst.dayOfYear = src.dayOfYear;
    dst.peakAmbientC = src.peakAmbientC;
    dst.diurnalRangeC = src.diurnalRangeC;
    dst.windSpeedMs = src.windSpeedMs;
    dst.humidityPct = src.humidityPct;
    dst._geometryDirty = false;
    dst._solarDirty = false;
    if (src.isGpuActive && src.isGpuActive() && dst._reseedCpuPopulationsFromMacro) {
      dst._reseedCpuPopulationsFromMacro();
    }
  }

  _setEngineMode(mode) {
    const res = this.solver.setEngineMode(mode, { warmupSteps: 18 });
    this._updateEngineUI(res);
    const activeAlt = this.renderer.options.altitude || 'street';
    this.renderer.streamlines.reset(this.solver, activeAlt);
    this._updateKPIs();
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
    return res;
  }

  _updateEngineUI(result = null) {
    const info = (result && result.info) || this.solver.getEngineInfo();
    const isGpu = info.activeBackend === 'webgl2-mrt';
    const isFallback = Boolean((result && result.fallback) || (!isGpu && info.fallbackReason));

    document.querySelectorAll('#engine-group .seg-btn').forEach((btn) => {
      const btnMode = btn.dataset.engine === 'gpu' ? 'gpu' : 'cpu';
      const active = isGpu ? btnMode === 'gpu' : btnMode === 'cpu';
      btn.classList.toggle('active', active);
      if (btnMode === 'gpu') {
        btn.classList.toggle('fallback', isFallback);
        btn.title = isFallback
          ? `WebGL2 float MRT unavailable (${info.fallbackReason}) — running CPU fallback`
          : isGpu
          ? `WebGL2 ${info.resolution} ${info.floatFormat || 'Float'} MRT active (${info.rendererName}) · Shortcut G`
          : 'WebGL2 MRT Float-Texture GPU D2Q9 solver (256×256 = 16× finer resolution · Shortcut G)';
      }
    });

    const badge = document.getElementById('engine-status-val');
    if (badge) {
      if (isGpu) {
        const fmt = info.floatFormat === 'RGBA16F' ? 'F16' : 'F32';
        badge.textContent = `GPU · 256² · ${fmt}`;
        badge.className = 'mono-val engine-badge gpu-active';
        badge.title = `${info.rendererName} (${info.cells.toLocaleString()} LBM cells)`;
      } else if (isFallback) {
        badge.textContent = 'CPU · Fallback';
        badge.className = 'mono-val engine-badge fallback';
        badge.title = info.fallbackReason || 'WebGL2 float MRT unavailable; using CPU LBM';
      } else {
        badge.textContent = `CPU · ${this.solver.nx}×${this.solver.ny}`;
        badge.className = 'mono-val engine-badge';
        badge.title = `CPU Float32Array D2Q9 solver (${this.solver.n.toLocaleString()} LBM cells)`;
      }
    }

    const brandSub = document.getElementById('brand-sub-text');
    if (brandSub) {
      brandSub.textContent = isGpu ? 'GPU 256² MRT · UTCI Lab' : 'D2Q9 Wind-Tunnel · UTCI Lab';
    }
  }

  selectBrush(brushId) {
    this.activeBrush = brushId;
    this.renderer.activeBrush = brushId;
    const meta = BRUSHES.find((b) => b.id === brushId);
    document.querySelectorAll('.brush-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.brush === brushId);
    });
    if (meta) {
      document.getElementById('brush-desc').textContent = `${meta.label}: ${meta.desc}`;
    }
    this.canvas.classList.toggle('is-probing', brushId === 'probe');
  }

  _pushUndo() {
    this.undoStack.push(this.solver.captureGeometrySnapshot());
    if (this.undoStack.length > 25) this.undoStack.shift();
  }

  undo() {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.solver.restoreGeometrySnapshot(snap);
    this.solver.step(2);
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    this._invalidateDiurnal(false);
    this._updateKPIs();
  }

  _paintAt(ix, iy) {
    const changed = this.solver.applyBrush(this.activeBrush, ix, iy, this.brushRadius);
    if (changed) {
      this.hasSculpted = true;
      this._diurnalDirty = true;
      // Immediate shadow + thermal feedback while dragging
      this.solver.updateGeometryAndSolar();
      this.solver._stepThermal(0.38);
      if (this.routeEnabled) {
        this._recomputeRoutes();
      }
      if (this.sliceOpen) {
        this._refreshCanyonSlice();
      }
    }
  }

  _paintLine(x0, y0, x1, y1) {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this._paintAt(Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t));
    }
  }

  _setWindDir(deg) {
    this.solver.setEnvironment({ windDirDeg: deg });
    this.baselineSolver.setEnvironment({ windDirDeg: deg });
    this._updateWindRoseUI(deg);
  }

  _updateWindRoseUI(deg) {
    const d = Math.round(((deg % 360) + 360) % 360);
    document.getElementById('wind-dir-val').textContent = `${compassCardinal(d)} ${d}°`;
    document.getElementById('wind-rose-arrow').setAttribute('transform', `rotate(${d} 40 40)`);
  }

  _setSolarHour(h) {
    this.solver.setEnvironment({ solarHour: h });
    this.baselineSolver.setEnvironment({ solarHour: h });
    this.solver.updateGeometryAndSolar();
    this.baselineSolver.updateGeometryAndSolar();
    this.solver._stepThermal(0.45);
    this.baselineSolver._stepThermal(0.45);
    this._updateSolarTelemetryUI();
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    if (this.diurnalOpen) {
      this._updateDiurnalHourReadout();
      this._renderDiurnalChart();
    }
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  _setDiurnalPlaying(playing) {
    this.diurnalPlaying = playing;
    const icon = document.getElementById('icon-play');
    icon.innerHTML = playing
      ? `<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>`
      : `<polygon points="7,4 20,12 7,20"/>`;
  }

  _setSplitMode(enabled) {
    this.renderer.options.splitMode = enabled;
    document.getElementById('btn-split').classList.toggle('active', enabled);
    document.getElementById('split-badges').classList.toggle('visible', enabled);
    document.body.classList.toggle('split-active', enabled);
    if (enabled) {
      this.baselineSolver.warmup(12);
    }
    if (this.routeEnabled) {
      this._recomputeRoutes();
    }
    this._updateKPIs();
  }

  _setRouteMode(enabled) {
    this.routeEnabled = enabled;
    this.renderer.options.showRoutes = enabled;
    document.getElementById('btn-coolpath').classList.toggle('active', enabled);
    document.getElementById('route-pill').classList.toggle('visible', enabled);

    if (enabled) {
      if (!this.routeStart || !this.routeEnd) {
        const defRoute = getDefaultRouteEndpoints(this.currentPresetId, this.solver);
        this.routeStart = defRoute.start;
        this.routeEnd = defRoute.end;
      }
      this._recomputeRoutes();
    } else {
      this._setRoutePlaceTarget(null);
      this.draggingPin = null;
      this.renderer.draggingPin = null;
      this.renderer.hoveredPin = null;
      this.canvas.classList.remove('is-hovering-pin');
      this.canvas.classList.remove('is-grabbing-pin');
    }
  }

  _setRoutePlaceTarget(target) {
    this.routePlaceTarget = target;
    this.renderer.routePlaceTarget = target;
    const btnA = document.getElementById('btn-place-a');
    const btnB = document.getElementById('btn-place-b');
    if (btnA) btnA.classList.toggle('active', target === 'a');
    if (btnB) btnB.classList.toggle('active', target === 'b');
  }

  _recomputeRoutes() {
    if (!this.routeStart || !this.routeEnd) return;
    this.routeData = computePedestrianRoutes(this.solver, this.routeStart, this.routeEnd);
    this.routeStart = this.routeData.start;
    this.routeEnd = this.routeData.end;
    this.renderer.routeData = this.routeData;

    if (this.renderer.options.splitMode) {
      this.baselineRouteData = computePedestrianRoutes(this.baselineSolver, this.routeStart, this.routeEnd);
      this.renderer.baselineRouteData = this.baselineRouteData;
    } else {
      this.baselineRouteData = null;
      this.renderer.baselineRouteData = null;
    }

    this._updateRoutePillUI();
  }

  _updateRoutePillUI() {
    const bodyEl = document.getElementById('route-pill-body');
    const blockedEl = document.getElementById('route-blocked-msg');
    if (!this.routeData || !this.routeData.reachable) {
      bodyEl.style.display = 'none';
      blockedEl.style.display = 'block';
      return;
    }

    bodyEl.style.display = 'flex';
    blockedEl.style.display = 'none';

    const sm = this.routeData.shortest.metrics;
    const cm = this.routeData.coolest.metrics;
    const cmp = this.routeData.comparison;

    document.getElementById('rt-short-dist').textContent =
      `${Math.round(sm.distanceM)}m · ${formatWalkTime(sm.walkTimeSec)}`;
    document.getElementById('rt-short-utci').textContent =
      `Avg ${formatTemp(sm.meanUtci, this.unit)}`;
    document.getElementById('rt-short-peak').textContent =
      `Pk ${formatTemp(sm.peakUtci, this.unit)}`;
    document.getElementById('rt-short-shade').textContent =
      `${Math.round(sm.shadePct)}% sh`;

    document.getElementById('rt-cool-dist').textContent =
      `${Math.round(cm.distanceM)}m · ${formatWalkTime(cm.walkTimeSec)}`;
    document.getElementById('rt-cool-utci').textContent =
      `Avg ${formatTemp(cm.meanUtci, this.unit)}`;
    document.getElementById('rt-cool-peak').textContent =
      `Pk ${formatTemp(cm.peakUtci, this.unit)}`;
    document.getElementById('rt-cool-shade').textContent =
      `${Math.round(cm.shadePct)}% sh`;

    const utciDrop = cmp.utciReductionC;
    document.getElementById('rt-delta-utci').textContent =
      `${formatDeltaTemp(-utciDrop, this.unit)} avg`;
    document.getElementById('rt-delta-dose').textContent =
      `-${cmp.doseReductionPct.toFixed(0)}% heat dose`;
    const shadeSign = cmp.shadeGainPct >= 0 ? '+' : '';
    document.getElementById('rt-delta-shade').textContent =
      `${shadeSign}${Math.round(cmp.shadeGainPct)}% shade`;
  }

  _syncCameraTiltButtons(tilt) {
    document.getElementById('btn-cam-iso').classList.toggle('active', tilt < 0.85);
    document.getElementById('btn-cam-plan').classList.toggle('active', tilt >= 0.85);
    document.getElementById('tilt-val').textContent = tilt >= 0.95 ? 'Plan 2D' : `${Math.round((1 - tilt) * 90 + 20)}° Iso`;
  }

  _updateSolarTelemetryUI() {
    const sp = this.solver.solarPos;
    document.getElementById('solar-clock').textContent = formatSolarHour(this.solver.solarHour);
    document.getElementById('solar-angles').textContent = `El ${Math.max(0, sp.elevationDeg).toFixed(0)}° · Az ${sp.azimuthDeg.toFixed(0)}°`;
    document.getElementById('solar-ghi').textContent = `GHI ${Math.round(sp.ghi)} W/m²`;
  }

  _updateLegend(force = false, stats = null) {
    const layer = this.renderer.options.layer;
    const titleEl = document.getElementById('legend-title');
    const unitEl = document.getElementById('legend-unit');
    const barEl = document.getElementById('legend-bar');
    const labelsEl = document.getElementById('legend-labels');
    const badgeEl = document.getElementById('legend-stress-badge');

    const s = stats || this.solver.computeStats();

    if (layer === 'utci') {
      const spec = buildThermalLegendSpec('utci', s.minUtci, s.maxUtci);
      const cat = getUTCIStressCategory(s.meanUtci);
      const key = `utci:${this.unit}:${spec.lo}:${spec.hi}:${cat.short}`;
      if (!force && this._lastLegendKey === key) return;
      this._lastLegendKey = key;

      titleEl.textContent = 'UTCI';
      unitEl.textContent = `°${this.unit}`;
      if (badgeEl) {
        badgeEl.style.display = 'inline-block';
        badgeEl.textContent = cat.short;
        badgeEl.title = `District mean UTCI: ${cat.label}`;
        badgeEl.style.color = cat.color;
        badgeEl.style.background = `${cat.color}24`;
        badgeEl.style.border = `1px solid ${cat.color}55`;
      }
      barEl.style.background = spec.gradient;
      const ticks = spec.ticks.map((c) => `${Math.round(this.unit === 'F' ? cToF(c) : c)}°`);
      labelsEl.innerHTML = ticks.map((t) => `<span>${t}</span>`).join('');
    } else if (layer === 'surface') {
      let minSurf = Infinity;
      let maxSurf = -Infinity;
      const st = this.solver.surfaceTemp;
      const bh = this.solver.buildingHeight;
      for (let i = 0; i < st.length; i++) {
        if (bh[i] > 0) continue;
        if (st[i] < minSurf) minSurf = st[i];
        if (st[i] > maxSurf) maxSurf = st[i];
      }
      if (!Number.isFinite(minSurf)) {
        minSurf = s.minUtci;
        maxSurf = s.maxUtci;
      }
      const spec = buildThermalLegendSpec('surface', minSurf, maxSurf);
      const key = `surface:${this.unit}:${spec.lo}:${spec.hi}`;
      if (!force && this._lastLegendKey === key) return;
      this._lastLegendKey = key;

      titleEl.textContent = 'Surface IR Temp';
      unitEl.textContent = `°${this.unit}`;
      if (badgeEl) badgeEl.style.display = 'none';
      barEl.style.background = spec.gradient;
      const ticks = spec.ticks.map((c) => `${Math.round(this.unit === 'F' ? cToF(c) : c)}°`);
      labelsEl.innerHTML = ticks.map((t) => `<span>${t}</span>`).join('');
    } else if (layer === 'wind') {
      const alt = this.renderer.options.altitude || 'street';
      const key = `wind:${alt}`;
      if (!force && this._lastLegendKey === key) return;
      this._lastLegendKey = key;

      const altSpec = ALTITUDE_LAYERS[alt] || ALTITUDE_LAYERS.street;
      titleEl.textContent =
        alt === 'roof'
          ? '35m Rooftop Canopy Wind'
          : alt === 'mid'
          ? '15m Mid-Canyon Wind'
          : `${altSpec.short} Street Wind Speed`;
      unitEl.textContent = 'm/s';
      if (badgeEl) badgeEl.style.display = 'none';
      barEl.style.background =
        'linear-gradient(90deg, #142044 0%, #1c5ca6 20%, #16aed4 42%, #34e8c6 65%, #fae05c 85%, #ff844c 100%)';
      labelsEl.innerHTML = ['0', '3', '6', '9', '13+'].map((t) => `<span>${t}</span>`).join('');
    } else if (layer === 'aqi') {
      const spec = buildAqiLegendSpec(s.maxAqi || 120);
      const aqiCat = s.aqiCategory || getAQICategory(s.meanAqi || 0);
      const key = `aqi:${spec.hi}:${aqiCat.short}`;
      if (!force && this._lastLegendKey === key) return;
      this._lastLegendKey = key;

      titleEl.textContent = 'AQI · PM2.5';
      unitEl.textContent = 'EPA';
      if (badgeEl) {
        badgeEl.style.display = 'inline-block';
        badgeEl.textContent = aqiCat.short;
        badgeEl.title = `District Mean AQI ${Math.round(s.meanAqi)} (${aqiCat.label}) · PM2.5 ${s.meanPm25.toFixed(1)} µg/m³ · NOx ${Math.round(s.meanNox)} ppb`;
        badgeEl.style.color = aqiCat.color;
        badgeEl.style.background = `${aqiCat.color}24`;
        badgeEl.style.border = `1px solid ${aqiCat.color}55`;
      }
      barEl.style.background = spec.gradient;
      labelsEl.innerHTML = spec.ticks.map((t) => `<span>${t}</span>`).join('');
    } else if (layer === 'humidity') {
      const spec = buildRhLegendSpec();
      const humCat = s.humidityCategory || getHumidityCategory(s.meanRh || this.solver.humidityPct, s.meanWetBulb || 20);
      const key = `humidity:${humCat.short}:${Math.round(s.meanRh || 0)}`;
      if (!force && this._lastLegendKey === key) return;
      this._lastLegendKey = key;

      titleEl.textContent = 'Relative Humidity';
      unitEl.textContent = '% RH';
      if (badgeEl) {
        badgeEl.style.display = 'inline-block';
        badgeEl.textContent = `${Math.round(s.meanRh)}% · ${humCat.short}`;
        badgeEl.title = `District Mean RH ${s.meanRh.toFixed(1)}% (${humCat.label}) · Dew Pt ${formatTemp(s.meanDewPoint, this.unit)} · Wet-Bulb ${formatTemp(s.meanWetBulb, this.unit)}`;
        badgeEl.style.color = humCat.color;
        badgeEl.style.background = `${humCat.color}24`;
        badgeEl.style.border = `1px solid ${humCat.color}55`;
      }
      barEl.style.background = spec.gradient;
      labelsEl.innerHTML = spec.ticks.map((t) => `<span>${t}</span>`).join('');
    } else {
      const key = 'vorticity';
      if (!force && this._lastLegendKey === key) return;
      this._lastLegendKey = key;

      titleEl.textContent = 'Wake Vorticity (Curl)';
      unitEl.textContent = '1/s';
      if (badgeEl) badgeEl.style.display = 'none';
      barEl.style.background =
        'linear-gradient(90deg, #fa4ec0 0%, #7d2f78 28%, #161e2e 50%, #1b788e 72%, #38ecff 100%)';
      labelsEl.innerHTML = ['-0.4', '-0.2', '0', '+0.2', '+0.4'].map((t) => `<span>${t}</span>`).join('');
    }
  }

  _updateKPIs() {
    const s = this.solver.computeStats();
    const b = this.hasSculpted ? this.baselineSolver.computeStats() : s;

    const isColdRegime = s.meanUtci < 9.0;
    const avgDelta = this.hasSculpted ? s.meanUtci - b.meanUtci : 0;
    const extCur = isColdRegime ? s.minUtci : s.maxUtci;
    const extBase = isColdRegime ? b.minUtci : b.maxUtci;
    const peakDelta = this.hasSculpted ? extCur - extBase : 0;

    document.getElementById('kpi-avg-utci').textContent = formatTemp(s.meanUtci, this.unit);
    const avgDeltaEl = document.getElementById('kpi-avg-delta');
    avgDeltaEl.textContent = formatDeltaTemp(avgDelta, this.unit);
    avgDeltaEl.className = `kpi-delta ${avgDelta < -0.15 ? 'cool' : avgDelta > 0.15 ? 'warm' : 'neutral'}`;

    const peakCard = document.getElementById('kpi-peak-utci').closest('.kpi-card');
    const peakLbl = peakCard ? peakCard.querySelector('.kpi-label') : null;
    if (peakLbl) {
      peakLbl.textContent = isColdRegime ? 'Min Chill Δ' : 'Peak Heat Δ';
    }
    document.getElementById('kpi-peak-utci').textContent = formatTemp(extCur, this.unit);
    const peakDeltaEl = document.getElementById('kpi-peak-delta');
    peakDeltaEl.textContent = formatDeltaTemp(peakDelta, this.unit);
    peakDeltaEl.className = `kpi-delta ${peakDelta < -0.15 ? 'cool' : peakDelta > 0.15 ? 'warm' : 'neutral'}`;

    document.getElementById('kpi-canopy').textContent =
      s.canopyCoverPct < 10 ? `${s.canopyCoverPct.toFixed(1)}%` : `${s.canopyCoverPct.toFixed(0)}%`;
    document.getElementById('kpi-vent').textContent = `${Math.round(s.ventilationIndex)}`;
    document.getElementById('kpi-vent-max').textContent = `${s.maxWindSpeed.toFixed(1)} m/s`;

    // Live stratified altitude-slice mean wind readout
    const alt = this.renderer.options.altitude || 'street';
    const altSpec = ALTITUDE_LAYERS[alt] || ALTITUDE_LAYERS.street;
    const sliceMean = alt === 'roof' ? s.meanWindRoof : alt === 'mid' ? s.meanWindMid : s.meanWindStreet;
    const altValEl = document.getElementById('altitude-speed-val');
    if (altValEl) {
      altValEl.textContent = `${altSpec.short} · ${sliceMean.toFixed(1)} m/s`;
    }

    // Live Air Quality badge inside Wind Tunnel & View (M17)
    const aqValEl = document.getElementById('traffic-aqi-val');
    if (aqValEl && s.aqiCategory) {
      const cat = s.aqiCategory;
      aqValEl.textContent = `AQI ${Math.round(s.meanAqi)} · ${cat.short}`;
      aqValEl.style.color = cat.color;
      aqValEl.style.background = `${cat.color}20`;
      aqValEl.style.borderColor = `${cat.color}55`;
      aqValEl.title = `Mean PM2.5 ${s.meanPm25.toFixed(1)} µg/m³ (Peak ${s.maxPm25.toFixed(1)}) · Mean NOx ${Math.round(s.meanNox)} ppb (Peak ${Math.round(s.maxNox)}) · Peak AQI ${Math.round(s.maxAqi)}`;
    }

    // Live Ambient Humidity badge inside Wind Tunnel & View (M18)
    const humValEl = document.getElementById('humidity-val');
    if (humValEl) {
      const ambRh = Math.round(this.solver.humidityPct ?? 35);
      const humCat = getHumidityCategory(ambRh, s.meanWetBulb ?? 20);
      humValEl.textContent = `${ambRh}% · ${humCat.short}`;
      humValEl.style.color = humCat.color;
      humValEl.style.background = `${humCat.color}20`;
      humValEl.style.borderColor = `${humCat.color}55`;
      humValEl.title = `Ambient ${ambRh}% RH · Street Mean ${s.meanRh.toFixed(1)}% (Peak ${s.maxRh.toFixed(0)}%) · Dew Pt ${formatTemp(s.meanDewPoint, this.unit)} · Wet-Bulb ${formatTemp(s.meanWetBulb, this.unit)}`;
    }

    // Update dynamic legend scale & live thermal/AQI/RH badge when regime shifts
    this._updateLegend(false, s);

    // Update split-screen comparison badges (adapts cleanly to AQI / RH% / thermal layers)
    if (this.renderer.options.layer === 'aqi') {
      const aqiDelta = this.hasSculpted ? Math.round(s.meanAqi - b.meanAqi) : 0;
      const aqiSign = aqiDelta > 0 ? '+' : '';
      document.getElementById('split-badge-base').textContent =
        `BASELINE · AQI ${Math.round(b.meanAqi)} · ${b.meanPm25.toFixed(1)} µg/m³`;
      document.getElementById('split-badge-cooled').textContent =
        `SCULPTED · AQI ${Math.round(s.meanAqi)} (${aqiSign}${aqiDelta}) · ${s.meanPm25.toFixed(1)} µg/m³`;
    } else if (this.renderer.options.layer === 'humidity') {
      const rhDelta = this.hasSculpted ? s.meanRh - b.meanRh : 0;
      const rhSign = rhDelta > 0.05 ? '+' : '';
      document.getElementById('split-badge-base').textContent =
        `BASELINE · RH ${Math.round(b.meanRh)}% · Tw ${formatTemp(b.meanWetBulb, this.unit)}`;
      document.getElementById('split-badge-cooled').textContent =
        `SCULPTED · RH ${Math.round(s.meanRh)}% (${rhSign}${rhDelta.toFixed(1)}%) · Tw ${formatTemp(s.meanWetBulb, this.unit)}`;
    } else {
      document.getElementById('split-badge-base').textContent =
        `BASELINE · ${formatTemp(b.meanUtci, this.unit)} AVG · ${formatTemp(extBase, this.unit)} ${isColdRegime ? 'MIN' : 'PEAK'}`;
      document.getElementById('split-badge-cooled').textContent =
        `SCULPTED · ${formatTemp(s.meanUtci, this.unit)} (${formatDeltaTemp(avgDelta, this.unit)})`;
    }

    // Live Urban Cooling Economics & ROI Dashboard update (M12)
    this._updateRoiDashboard(s, b);

    // Live Guided Urban-Cooling Mission Evaluator & Scoring update (M19)
    this._updateMissionTelemetry(s, b);
  }

  _setRoiOpen(open) {
    this.roiOpen = Boolean(open);
    const drawer = document.getElementById('roi-drawer');
    const btn = document.getElementById('btn-roi');
    if (drawer) drawer.classList.toggle('visible', this.roiOpen);
    if (btn) btn.classList.toggle('active', this.roiOpen);

    if (this.roiOpen) {
      if (this.missionsOpen) {
        this._setMissionsOpen(false);
      }
      if (this.diurnalOpen) {
        this._setDiurnalOpen(false);
      }
      if (this.blueprintOpen) {
        this._setBlueprintOpen(false);
      }
      if (this.sliceOpen) {
        this._setSliceOpen(false);
      }
      if (window.innerWidth < 768 && this._setPanelCollapsed) {
        this._setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', true);
        this._setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', true);
      }
      this._updateRoiDashboard();
    }
  }

  _runBudgetOptimizer() {
    this._pushUndo();
    const activeMission = this.activeMissionId ? getMissionById(this.activeMissionId) : null;
    const plan = optimizeCoolingPlan(this.solver, this.roiBudgetUSD, {
      baseline: this.baselineSolver,
      resetToBaseline: true,
      focusZone: activeMission && activeMission.focusZone ? activeMission.focusZone : null,
    });
    if (plan.appliedCount > 0) {
      this.hasSculpted = true;
      this.solver.warmup(44);
      this.renderer.plumes.reset(this.solver);
      if (window.innerWidth >= 768 && !this.renderer.options.splitMode) {
        this._setSplitMode(true);
      }
      if (this.routeEnabled) {
        this._recomputeRoutes();
      }
      this._invalidateDiurnal(false);
    }
    this._updateKPIs();
  }

  _updateRoiDashboard(curStats = null, baseStats = null) {
    const s = curStats || this.solver.computeStats();
    const b = baseStats || (this.hasSculpted ? this.baselineSolver.computeStats() : s);
    const econ = computeCoolingEconomics(this.solver, this.baselineSolver, {
      currentStats: s,
      baselineStats: b,
    });

    const degScale = this.unit === 'F' ? 1.8 : 1.0;
    const uSym = `°${this.unit}`;

    const effVal = econ.efficiencyCPer100k * degScale;
    const effBadge = document.getElementById('roi-eff-badge');
    if (effBadge) {
      if (econ.totalCapexUSD > 0) {
        effBadge.textContent = `${effVal >= 0 ? effVal.toFixed(2) : effVal.toFixed(2)}${uSym}/$100k`;
        effBadge.className = `roi-eff-badge ${effVal > 0.05 ? 'cool' : 'neutral'}`;
      } else {
        effBadge.textContent = `0.00${uSym}/$100k`;
        effBadge.className = 'roi-eff-badge neutral';
      }
    }

    const capexEl = document.getElementById('roi-capex');
    if (capexEl) capexEl.textContent = formatCurrencyCompact(econ.totalCapexUSD);

    const omEl = document.getElementById('roi-om');
    if (omEl) omEl.textContent = `${formatCurrencyCompact(econ.annualOmUSD)}/yr`;

    const waterEl = document.getElementById('roi-water');
    if (waterEl) {
      waterEl.textContent = `${econ.waterM3PerDay.toFixed(1)} m³/d`;
      waterEl.className = `roi-kpi-val ${econ.waterM3PerDay > 0.05 ? 'cyan' : ''}`;
      waterEl.title = `${Math.round(econ.waterLPerHr)} L/hr peak daytime water usage`;
    }

    const meanDropEl = document.getElementById('roi-mean-drop');
    if (meanDropEl) {
      const dMean = -econ.meanUtciReductionC;
      meanDropEl.textContent = formatDeltaTemp(dMean, this.unit);
      meanDropEl.className = `roi-kpi-val ${dMean < -0.05 ? 'cool' : dMean > 0.05 ? 'warm' : 'neutral'}`;
    }

    const peakDropEl = document.getElementById('roi-peak-drop');
    if (peakDropEl) {
      const dPeak = -econ.peakUtciReductionC;
      peakDropEl.textContent = formatDeltaTemp(dPeak, this.unit);
      peakDropEl.className = `roi-kpi-val ${dPeak < -0.05 ? 'cool' : dPeak > 0.05 ? 'warm' : 'neutral'}`;
    }

    const costDegEl = document.getElementById('roi-cost-per-deg');
    if (costDegEl) {
      if (econ.costPerDegreeUSD > 0) {
        const scaledCostPerDeg = econ.costPerDegreeUSD / degScale;
        costDegEl.textContent = `${formatCurrencyCompact(scaledCostPerDeg)}/${uSym}`;
      } else {
        costDegEl.textContent = '--';
      }
    }

    const cellCntEl = document.getElementById('roi-cell-count');
    if (cellCntEl) {
      cellCntEl.textContent = `${econ.totalCells} cells · ${econ.totalAreaM2.toLocaleString()} m²`;
    }

    const stackBar = document.getElementById('roi-stack-bar');
    if (stackBar) {
      if (econ.totalCapexUSD <= 0) {
        stackBar.innerHTML = '';
      } else {
        stackBar.innerHTML = econ.breakdown
          .filter((item) => item.capexUSD > 0)
          .map(
            (item) =>
              `<span class="roi-stack-seg" style="width:${item.sharePct.toFixed(1)}%;background:${item.color};" title="${item.name}: ${formatCurrencyCompact(item.capexUSD)} (${item.sharePct.toFixed(0)}%)"></span>`
          )
          .join('');
      }
    }

    const listEl = document.getElementById('roi-breakdown-list');
    if (listEl) {
      listEl.innerHTML = econ.breakdown
        .map((item) => {
          const isActive = item.cells > 0;
          const waterLabel =
            item.waterLPerHr > 0
              ? `${Math.round(item.waterLPerHr)} L/h`
              : '0 H₂O';
          const waterCls = item.waterLPerHr > 0 ? 'wet' : 'zero';
          return `
            <div class="roi-row ${isActive ? 'active' : ''}">
              <span class="roi-row-name"><span class="roi-swatch" style="background:${item.color}"></span>${item.short}</span>
              <span class="roi-cell-num">×${item.cells}</span>
              <span class="roi-money">${formatCurrencyCompact(item.capexUSD)}</span>
              <span class="roi-money roi-om-cell">${formatCurrencyCompact(item.annualOmUSD)}/y</span>
              <span class="roi-water-cell ${waterCls}">${waterLabel}</span>
            </div>
          `;
        })
        .join('');
    }

    const co2El = document.getElementById('roi-co2');
    if (co2El) {
      co2El.textContent =
        econ.co2KgPerYr >= 1000
          ? `CO₂ ${econ.co2TonnesPerYr.toFixed(1)} t/yr`
          : `CO₂ ${Math.round(econ.co2KgPerYr)} kg/yr`;
    }
    const stormEl = document.getElementById('roi-storm');
    if (stormEl) {
      stormEl.textContent = `Storm ${Math.round(econ.stormwaterM3PerYr)} m³/yr`;
    }
    const hvacEl = document.getElementById('roi-hvac');
    if (hvacEl) {
      hvacEl.textContent =
        econ.hvacKwhPerYr >= 1000
          ? `HVAC ${econ.hvacMwhPerYr.toFixed(1)} MWh/yr`
          : `HVAC ${Math.round(econ.hvacKwhPerYr)} kWh/yr`;
    }
  }

  _updateMicroProbe() {
    const probe = document.getElementById('micro-probe');
    const cell = this.renderer.hoverCell;
    if (!this.isPointerOverCanvas || !cell || !cell.inBounds || this.isOrbiting || this.isPanning || this.isDraggingSplit) {
      probe.classList.remove('visible');
      return;
    }

    const idx = cell.iy * this.solver.nx + cell.ix;
    // In split mode, inspect whichever city side the cursor is over
    const inspectingBase =
      this.renderer.options.splitMode &&
      this.hoverScreen.x < this.renderer.width * this.renderer.options.splitRatio;
    const activeSolver = inspectingBase ? this.baselineSolver : this.solver;

    const h = activeSolver.buildingHeight[idx];
    let surfTitle;
    if (h > 0) {
      const rName = ROOF_PROPS[activeSolver.roofType[idx]].name;
      surfTitle = `${Math.round(h)}m Building · ${rName}`;
    } else {
      const gName = GROUND_PROPS[activeSolver.groundType[idx]].name;
      const cType = activeSolver.canopyType[idx];
      surfTitle = cType !== CANOPY.NONE ? `${CANOPY_PROPS[cType].name} · ${gName}` : gName;
    }

    const sh = activeSolver.shadow[idx];
    const isShaded = sh > 0.45 || !activeSolver.solarPos.isDay;
    const sunEl = document.getElementById('probe-sun');
    sunEl.textContent = !activeSolver.solarPos.isDay ? 'Night' : isShaded ? 'Shaded' : 'Sunlit';
    sunEl.className = `probe-sun-pill ${isShaded ? 'shaded' : 'sunlit'}`;

    const utci = activeSolver.utci[idx];
    const cat = getUTCIStressCategory(utci);
    document.getElementById('probe-surface').textContent = surfTitle;

    const utciEl = document.getElementById('probe-utci');
    utciEl.textContent = formatTemp(utci, this.unit);
    utciEl.style.color = cat.color;

    const stressEl = document.getElementById('probe-stress');
    stressEl.textContent = cat.short;
    stressEl.style.background = `${cat.color}28`;
    stressEl.style.color = cat.color;

    document.getElementById('probe-air').textContent = formatTemp(activeSolver.airTemp[idx], this.unit);
    document.getElementById('probe-mrt').textContent = formatTemp(activeSolver.mrt[idx], this.unit);

    const alt = this.renderer.options.altitude || 'street';
    const altSpec = ALTITUDE_LAYERS[alt] || ALTITUDE_LAYERS.street;
    const windVal = alt === 'roof' ? activeSolver.speedRoof[idx] : alt === 'mid' ? activeSolver.speedMid[idx] : activeSolver.speed[idx];
    document.getElementById('probe-wind-lbl').textContent = `Wind (${altSpec.short})`;
    document.getElementById('probe-wind').textContent =
      h > altSpec.obstacleCutoffM ? 'Solid Tower' : `${windVal.toFixed(1)} m/s`;

    const w = activeSolver.wVel[idx];
    const plumeEl = document.getElementById('probe-plume');
    const arrow = w > 0.08 ? '↑' : w < -0.08 ? '↓' : '·';
    const wSign = w > 0.04 ? '+' : '';
    plumeEl.textContent = `${arrow} ${wSign}${w.toFixed(2)} m/s`;
    plumeEl.style.color = w > 0.15 ? '#fb923c' : w < -0.10 ? '#38bdf8' : '#cbd5e1';

    document.getElementById('probe-surf').textContent = formatTemp(activeSolver.surfaceTemp[idx], this.unit);
    document.getElementById('probe-svf').textContent = activeSolver.svf[idx].toFixed(2);

    // Local coupled Psychrometric telemetry: RH %, Dew Point, Wet-Bulb °C (M18)
    const rhVal = activeSolver.relHumidity ? activeSolver.relHumidity[idx] : activeSolver.humidityPct;
    const dewVal = activeSolver.dewPoint ? activeSolver.dewPoint[idx] : activeSolver.ambientTempC;
    const twVal = activeSolver.wetBulb ? activeSolver.wetBulb[idx] : activeSolver.ambientTempC;
    const humCat = getHumidityCategory(rhVal, twVal);
    const rhEl = document.getElementById('probe-rh');
    const dewEl = document.getElementById('probe-dew');
    const twEl = document.getElementById('probe-wetbulb');
    if (rhEl) {
      rhEl.textContent = `${Math.round(rhVal)}%`;
      rhEl.style.color = humCat.color;
    }
    if (dewEl) dewEl.textContent = formatTemp(dewVal, this.unit);
    if (twEl) {
      twEl.textContent = formatTemp(twVal, this.unit);
      twEl.style.color = twVal >= 29.0 ? '#f43f5e' : twVal >= 25.0 ? '#fbbf24' : '#7dd3fc';
    }

    // Local coupled Air Quality telemetry: PM2.5, NOx & US EPA AQI (M17)
    const pmVal = activeSolver.pm25 ? activeSolver.pm25[idx] : 0;
    const noxVal = activeSolver.nox ? activeSolver.nox[idx] : 0;
    const aqiVal = activeSolver.aqi ? activeSolver.aqi[idx] : 0;
    const aqiCat = getAQICategory(aqiVal);
    const pmEl = document.getElementById('probe-pm25');
    const noxEl = document.getElementById('probe-nox');
    const aqiEl = document.getElementById('probe-aqi');
    if (pmEl) pmEl.textContent = h > 0 ? 'Roof' : `${pmVal.toFixed(1)} µg/m³`;
    if (noxEl) noxEl.textContent = h > 0 ? '--' : `${Math.round(noxVal)} ppb`;
    if (aqiEl) {
      if (h > 0) {
        aqiEl.textContent = 'Solid';
        aqiEl.style.color = '#94a3b8';
        aqiEl.style.background = 'rgba(148, 163, 184, 0.16)';
      } else {
        aqiEl.textContent = `${Math.round(aqiVal)} · ${aqiCat.short}`;
        aqiEl.style.color = aqiCat.color;
        aqiEl.style.background = `${aqiCat.color}28`;
      }
    }

    // Local delta vs baseline (AQI/PM2.5 in AQI layer, RH/Tw in RH% layer, UTCI in thermal/wind layers)
    const deltaBar = document.getElementById('probe-delta-bar');
    const deltaLbl = document.getElementById('probe-delta-lbl');
    const dv = document.getElementById('probe-delta-val');
    if (this.renderer.options.layer === 'aqi' && h <= 0) {
      const dPm = this.solver.pm25[idx] - this.baselineSolver.pm25[idx];
      const dAqi = Math.round(this.solver.aqi[idx] - this.baselineSolver.aqi[idx]);
      if (this.hasSculpted && (Math.abs(dPm) > 0.3 || Math.abs(dAqi) >= 1)) {
        deltaBar.style.display = 'flex';
        if (deltaLbl) deltaLbl.textContent = 'Δ PM2.5 / AQI';
        const pmSign = dPm > 0 ? '+' : '';
        const aqiSign = dAqi > 0 ? '+' : '';
        dv.textContent = `${pmSign}${dPm.toFixed(1)} µg · ${aqiSign}${dAqi}`;
        dv.style.color = dPm < 0 ? '#34d399' : '#fb7185';
      } else {
        deltaBar.style.display = 'none';
      }
    } else if (this.renderer.options.layer === 'humidity' && h <= 0) {
      const dRh = this.solver.relHumidity[idx] - this.baselineSolver.relHumidity[idx];
      const dTw = this.solver.wetBulb[idx] - this.baselineSolver.wetBulb[idx];
      if (this.hasSculpted && (Math.abs(dRh) > 0.5 || Math.abs(dTw) > 0.15)) {
        deltaBar.style.display = 'flex';
        if (deltaLbl) deltaLbl.textContent = 'Δ RH / Wet-Bulb';
        const rhSign = dRh > 0 ? '+' : '';
        dv.textContent = `${rhSign}${dRh.toFixed(1)}% · ${formatDeltaTemp(dTw, this.unit)}`;
        dv.style.color = dTw < -0.1 ? '#34d399' : '#38bdf8';
      } else {
        deltaBar.style.display = 'none';
      }
    } else {
      const localDelta = this.solver.utci[idx] - this.baselineSolver.utci[idx];
      if (this.hasSculpted && Math.abs(localDelta) > 0.15) {
        deltaBar.style.display = 'flex';
        if (deltaLbl) deltaLbl.textContent = 'Δ vs Baseline';
        dv.textContent = formatDeltaTemp(localDelta, this.unit);
        dv.style.color = localDelta < 0 ? '#34d399' : '#fb7185';
      } else {
        deltaBar.style.display = 'none';
      }
    }

    // Smart positioning so micro-probe never overflows viewport edges
    const pad = 18;
    const pw = 226;
    const ph = 296;
    let left = this.hoverScreen.x + pad;
    let top = this.hoverScreen.y + pad;
    if (left + pw > window.innerWidth - 12) left = this.hoverScreen.x - pw - pad;
    if (top + ph > window.innerHeight - 86) top = this.hoverScreen.y - ph - pad;
    probe.style.left = `${Math.max(12, left)}px`;
    probe.style.top = `${Math.max(82, top)}px`;
    probe.classList.add('visible');
  }

  /* ==================== 24H DIURNAL THERMAL PROFILE & HISTOGRAM (M13) ==================== */
  _setDiurnalOpen(open) {
    this.diurnalOpen = Boolean(open);
    const drawer = document.getElementById('diurnal-drawer');
    const btn = document.getElementById('btn-diurnal-profile');
    if (drawer) drawer.classList.toggle('visible', this.diurnalOpen);
    if (btn) {
      btn.classList.toggle('active', this.diurnalOpen);
      btn.setAttribute('aria-expanded', String(this.diurnalOpen));
    }
    document.body.classList.toggle('diurnal-open', this.diurnalOpen);

    if (this.diurnalOpen) {
      if (this.roiOpen) {
        this._setRoiOpen(false);
      }
      if (this.missionsOpen) {
        this._setMissionsOpen(false);
      }
      if (this.blueprintOpen) {
        this._setBlueprintOpen(false);
      }
      if (this.sliceOpen) {
        this._setSliceOpen(false);
      }
      if (window.innerWidth < 768 && this._setPanelCollapsed) {
        this._setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', true);
        this._setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', true);
      }
      if (this._diurnalDirty || !this.diurnalProfile) {
        this._refreshDiurnalProfile();
      } else {
        this._updateDiurnalKPIs();
        this._updateDiurnalHourReadout();
        this._renderDiurnalChart();
      }
    }
  }

  _invalidateDiurnal(invalidateBaseline = false) {
    this._diurnalDirty = true;
    if (invalidateBaseline) {
      this._diurnalBaselineDirty = true;
      this._baselineDiurnalSeries = null;
    }
    if (this.diurnalOpen) {
      this._refreshDiurnalProfile();
    }
  }

  _refreshDiurnalProfile() {
    if (this._diurnalBaselineDirty || !this._baselineDiurnalSeries) {
      this._baselineDiurnalSeries = computeCityDiurnalSeries(this.baselineSolver);
      this._diurnalBaselineDirty = false;
    }
    this.diurnalProfile = computeDiurnalProfile(this.solver, this.baselineSolver, {
      baselineSeries: this._baselineDiurnalSeries,
    });
    this._diurnalDirty = false;
    this._updateDiurnalKPIs();
    this._updateDiurnalHourReadout();
    this._renderDiurnalChart();
  }

  _updateDiurnalKPIs() {
    if (!this.diurnalProfile) return;
    const k = this.diurnalProfile.kpis;
    const degScale = this.unit === 'F' ? 1.8 : 1.0;
    const uSym = `°${this.unit}`;

    // 1. Daily Cooling Degree-Hours Saved (°C·h or °F·h)
    const dhEl = document.getElementById('diurnal-kpi-dh');
    if (dhEl) {
      const dhVal = k.coolingDegreeHoursSaved * degScale;
      const sign = dhVal > 0.05 ? '+' : '';
      dhEl.textContent = `${sign}${dhVal.toFixed(1)} ${uSym}·h`;
      dhEl.className = `diurnal-kpi-val ${dhVal > 0.2 ? 'cool' : dhVal < -0.2 ? 'warm' : 'neutral'}`;
    }

    // 2. Peak Stress Hours (>38°C) — or Cold Stress Hours (<9°C) in Winter
    const stressLblEl = document.getElementById('diurnal-kpi-stress-lbl');
    const stressEl = document.getElementById('diurnal-kpi-stress');
    const isColdDay = k.peakMeanUtci < 14.0 && k.coldStressHours > 0;
    if (stressLblEl && stressEl) {
      if (isColdDay) {
        stressLblEl.textContent = `Cold Stress <${this.unit === 'F' ? '48°' : '9°'}`;
        stressEl.textContent = `${k.coldStressHours}h / 24h`;
        stressEl.className = 'diurnal-kpi-val cyan';
      } else {
        stressLblEl.textContent = `Peak Stress >${this.unit === 'F' ? '100°' : '38°'}`;
        const saved = k.peakStressHoursSaved;
        if (this.diurnalProfile.hasBaselineDiff && saved !== 0) {
          const arrow = saved > 0 ? `↓-${saved}h` : `↑+${Math.abs(saved)}h`;
          stressEl.innerHTML = `${k.peakStressHours}h <span class="diurnal-kpi-sub" style="color:${saved > 0 ? '#34d399' : '#fb7185'}">${arrow}</span>`;
        } else {
          stressEl.textContent = `${k.peakStressHours}h / 24h`;
        }
        stressEl.className = `diurnal-kpi-val ${k.peakStressHours >= 6 ? 'warm' : k.peakStressHours > 0 ? 'amber' : 'cool'}`;
      }
    }

    // 3. Comfortable Walkable Hours (9–26°C)
    const comfortEl = document.getElementById('diurnal-kpi-comfort');
    if (comfortEl) {
      const gain = k.comfortableHoursGained;
      if (this.diurnalProfile.hasBaselineDiff && Math.abs(gain) >= 0.1) {
        const sign = gain > 0 ? '+' : '';
        comfortEl.innerHTML = `${k.comfortableWalkableHours.toFixed(1)}h <span class="diurnal-kpi-sub" style="color:${gain > 0 ? '#34d399' : '#fb7185'}">${sign}${gain.toFixed(1)}h</span>`;
      } else {
        comfortEl.textContent = `${k.comfortableWalkableHours.toFixed(1)}h`;
      }
      comfortEl.className = `diurnal-kpi-val ${k.comfortableWalkableHours >= 8 ? 'cool' : k.comfortableWalkableHours >= 3 ? 'cyan' : 'neutral'}`;
    }

    // 4. Peak Hour Timestamp & Temperature
    const peakEl = document.getElementById('diurnal-kpi-peak');
    if (peakEl) {
      const peakT = this.diurnalMetric === 'peak' ? k.peakMaxUtci : k.peakMeanUtci;
      peakEl.textContent = `${k.peakHourLabel} · ${formatTemp(peakT, this.unit)}`;
      peakEl.className = `diurnal-kpi-val ${peakT >= 38 ? 'warm' : peakT < 9 ? 'cyan' : 'amber'}`;
    }
  }

  _updateDiurnalHourReadout() {
    const el = document.getElementById('diurnal-hour-readout');
    if (!el || !this.diurnalProfile) return;

    const hIdx = this.diurnalHoverHour !== null
      ? this.diurnalHoverHour
      : clamp(Math.floor(this.solver.solarHour), 0, 23);
    const tr = this.diurnalProfile.treated[hIdx];
    const bs = this.diurnalProfile.baseline[hIdx];
    if (!tr || !bs) return;

    const key = this.diurnalMetric === 'peak' ? 'peakUtci' : 'meanUtci';
    const trVal = tr[key];
    const bsVal = bs[key];
    const diff = trVal - bsVal;

    if (this.diurnalProfile.hasBaselineDiff && Math.abs(diff) >= 0.05) {
      el.textContent = `${tr.label} · Base ${formatTemp(bsVal, this.unit)} → ${formatTemp(trVal, this.unit)} (${formatDeltaTemp(diff, this.unit)})`;
    } else {
      el.textContent = `${tr.label} · ${formatTemp(trVal, this.unit)} · Click chart to jump hour`;
    }
  }

  _hourFromDiurnalPointer(ev) {
    const canvas = document.getElementById('diurnal-canvas');
    if (!canvas || !this._diurnalChartGeom) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const { padL, plotW } = this._diurnalChartGeom;
    if (plotW <= 10) return null;
    const norm = clamp((x - padL) / plotW, 0, 0.9999);
    const hourIdx = clamp(Math.floor(norm * 24), 0, 23);
    return { hourIdx, continuousHour: norm * 24 };
  }

  _renderDiurnalChart() {
    if (!this.diurnalOpen || !this.diurnalProfile) return;
    const canvas = document.getElementById('diurnal-canvas');
    if (!canvas) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 40 || h < 40) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const padL = 36;
    const padR = 10;
    const padT = 16;
    const padB = 18;
    const plotW = Math.max(40, w - padL - padR);
    const innerH = Math.max(40, h - padT - padB);
    const sparkH = Math.round(innerH * 0.62);
    const gapH = 8;
    const ySparkTop = padT;
    const ySparkBot = ySparkTop + sparkH;
    const yHistTop = ySparkBot + gapH;
    const histH = Math.max(18, (h - padB) - yHistTop);
    const yHistBot = yHistTop + histH;

    this._diurnalChartGeom = { padL, padR, plotW, ySparkTop, ySparkBot, yHistTop, yHistBot };

    const treated = this.diurnalProfile.treated;
    const baseline = this.diurnalProfile.baseline;
    const metricKey = this.diurnalMetric === 'peak' ? 'peakUtci' : 'meanUtci';
    const colW = plotW / 24;
    const xCenter = (hourIdx) => padL + (hourIdx + 0.5) * colW;
    const xAtContHour = (contH) => padL + (clamp(contH, 0, 24) / 24) * plotW;

    // 1. Determine Y temperature scale across both Baseline & Treated curves
    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (let i = 0; i < 24; i++) {
      const a = treated[i][metricKey];
      const b = baseline[i][metricKey];
      if (a < rawMin) rawMin = a;
      if (b < rawMin) rawMin = b;
      if (a > rawMax) rawMax = a;
      if (b > rawMax) rawMax = b;
    }
    const yMin = Math.floor((rawMin - 2.5) / 5) * 5;
    const yMax = Math.ceil((rawMax + 2.5) / 5) * 5;
    const ySpan = Math.max(10, yMax - yMin);
    const yForC = (c) => ySparkBot - ((c - yMin) / ySpan) * sparkH;

    // 2. Subtle night shading columns across upper sparkline plot
    ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
    for (let i = 0; i < 24; i++) {
      if (!treated[i].isDay) {
        ctx.fillRect(padL + i * colW, ySparkTop, colW + 0.5, sparkH);
      }
    }

    // 3. Horizontal temperature gridlines & Y-axis labels
    const tickCount = 3;
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= tickCount; t++) {
      const frac = t / tickCount;
      const tempC = yMin + frac * ySpan;
      const yy = ySparkBot - frac * sparkH;
      ctx.strokeStyle = 'rgba(148, 179, 214, 0.11)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + plotW, yy);
      ctx.stroke();

      const disp = this.unit === 'F' ? Math.round(cToF(tempC)) : Math.round(tempC);
      ctx.fillStyle = 'rgba(152, 171, 196, 0.8)';
      ctx.fillText(`${disp}°`, padL - 5, yy);
    }

    // 4. Reference thermal threshold lines (38°C extreme heat, 26°C comfort ceiling, 9°C cold)
    const refThresholds = [
      { c: 38, color: 'rgba(244, 63, 94, 0.34)' },
      { c: 26, color: 'rgba(16, 185, 129, 0.32)' },
      { c: 9, color: 'rgba(56, 189, 248, 0.30)' },
    ];
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1;
    for (const ref of refThresholds) {
      if (ref.c > yMin + 1 && ref.c < yMax - 1) {
        const ry = yForC(ref.c);
        ctx.strokeStyle = ref.color;
        ctx.beginPath();
        ctx.moveTo(padL, ry);
        ctx.lineTo(padL + plotW, ry);
        ctx.stroke();
      }
    }
    ctx.restore();

    // 5. Shaded area between Baseline and Treated curves (visualizing Degree-Hours Saved!)
    if (this.diurnalProfile.hasBaselineDiff) {
      for (let i = 0; i < 23; i++) {
        const x0 = xCenter(i);
        const x1 = xCenter(i + 1);
        const yb0 = yForC(baseline[i][metricKey]);
        const yb1 = yForC(baseline[i + 1][metricKey]);
        const yt0 = yForC(treated[i][metricKey]);
        const yt1 = yForC(treated[i + 1][metricKey]);
        const avgCooling = (baseline[i][metricKey] - treated[i][metricKey]) +
          (baseline[i + 1][metricKey] - treated[i + 1][metricKey]);

        ctx.beginPath();
        ctx.moveTo(x0, yb0);
        ctx.lineTo(x1, yb1);
        ctx.lineTo(x1, yt1);
        ctx.lineTo(x0, yt0);
        ctx.closePath();

        if (avgCooling >= 0) {
          const grad = ctx.createLinearGradient(0, Math.min(yb0, yb1), 0, Math.max(yt0, yt1));
          grad.addColorStop(0, 'rgba(16, 185, 129, 0.36)');
          grad.addColorStop(1, 'rgba(34, 211, 238, 0.14)');
          ctx.fillStyle = grad;
        } else {
          ctx.fillStyle = 'rgba(244, 63, 94, 0.22)';
        }
        ctx.fill();
      }
    } else {
      // Soft ambient gradient under single baseline/active curve
      ctx.beginPath();
      ctx.moveTo(xCenter(0), ySparkBot);
      for (let i = 0; i < 24; i++) {
        ctx.lineTo(xCenter(i), yForC(treated[i][metricKey]));
      }
      ctx.lineTo(xCenter(23), ySparkBot);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, ySparkTop, 0, ySparkBot);
      grad.addColorStop(0, 'rgba(34, 211, 238, 0.20)');
      grad.addColorStop(1, 'rgba(34, 211, 238, 0.02)');
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // 6. Baseline Dashed Coral Sparkline
    ctx.save();
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = this.diurnalProfile.hasBaselineDiff ? 1.7 : 1.15;
    ctx.globalAlpha = this.diurnalProfile.hasBaselineDiff ? 0.92 : 0.45;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const xx = xCenter(i);
      const yy = yForC(baseline[i][metricKey]);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    }
    ctx.stroke();
    ctx.restore();

    // 7. Treated Glowing Cyan-Emerald Sparkline
    ctx.save();
    const lineGrad = ctx.createLinearGradient(padL, 0, padL + plotW, 0);
    lineGrad.addColorStop(0, '#38bdf8');
    lineGrad.addColorStop(0.5, '#22d3ee');
    lineGrad.addColorStop(1, '#10b981');
    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(34, 211, 238, 0.55)';
    ctx.shadowBlur = 7;
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const xx = xCenter(i);
      const yy = yForC(treated[i][metricKey]);
      if (i === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    }
    ctx.stroke();
    ctx.restore();

    // 8. Lower Plot: 24-Hour Thermal Stress Category Stacked Histogram
    ctx.fillStyle = 'rgba(15, 23, 40, 0.55)';
    ctx.fillRect(padL, yHistTop, plotW, histH);

    // Subtle Y-axis label for histogram ("100%" / "0%")
    ctx.fillStyle = 'rgba(100, 119, 145, 0.85)';
    ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('100%', padL - 5, yHistTop);
    ctx.textBaseline = 'bottom';
    ctx.fillText('0%', padL - 5, yHistBot);

    const barGap = colW > 12 ? 2 : 1;
    const barW = Math.max(2, colW - barGap);
    for (let i = 0; i < 24; i++) {
      const bands = treated[i].bands;
      const bx = padL + i * colW + barGap * 0.5;
      let yCursor = yHistBot;

      for (let b = 0; b < DIURNAL_STRESS_BANDS.length; b++) {
        const spec = DIURNAL_STRESS_BANDS[b];
        const frac = bands[spec.key] || 0;
        if (frac <= 0.0005) continue;
        const segH = frac * histH;
        yCursor -= segH;
        ctx.fillStyle = spec.color;
        ctx.fillRect(bx, yCursor, barW, segH + 0.35);
      }
    }

    // 9. Hover Hour Column Highlight
    if (this.diurnalHoverHour !== null) {
      const hx = padL + this.diurnalHoverHour * colW;
      ctx.fillStyle = 'rgba(224, 242, 254, 0.09)';
      ctx.fillRect(hx, ySparkTop, colW, yHistBot - ySparkTop);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.48)';
      ctx.lineWidth = 1;
      ctx.strokeRect(hx + 0.5, ySparkTop + 0.5, colW - 1, yHistBot - ySparkTop - 1);
    }

    // 10. Synced Vertical Playhead Marker (tracks live solarHour smoothly!)
    const sh = ((this.solver.solarHour % 24) + 24) % 24;
    const playX = xAtContHour(sh);
    const h0 = Math.floor(sh) % 24;
    const h1 = (h0 + 1) % 24;
    const fracH = sh - Math.floor(sh);
    const interpVal = treated[h0][metricKey] * (1 - fracH) + treated[h1][metricKey] * fracH;
    const playY = yForC(interpVal);

    ctx.save();
    ctx.strokeStyle = 'rgba(254, 243, 199, 0.88)';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(251, 191, 36, 0.6)';
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.moveTo(playX, ySparkTop - 1);
    ctx.lineTo(playX, yHistBot);
    ctx.stroke();

    // Glowing playhead node on the Treated curve
    ctx.fillStyle = '#fef3c7';
    ctx.beginPath();
    ctx.arc(playX, playY, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#070b14';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Compact floating timestamp pill at top of playhead
    const pillTxt = formatSolarHour(sh);
    ctx.shadowBlur = 0;
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const pillW = 34;
    const pillH = 13;
    const pillX = clamp(playX - pillW * 0.5, padL, padL + plotW - pillW);
    const pillY = 1.5;
    ctx.fillStyle = 'rgba(251, 191, 36, 0.22)';
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fef3c7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pillTxt, pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);
    ctx.restore();

    // 11. X-Axis Hour Labels (00, 03, 06, 09, 12, 15, 18, 21, 24)
    ctx.fillStyle = 'rgba(152, 171, 196, 0.78)';
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tickHours = w < 380 ? [0, 6, 12, 18, 24] : [0, 3, 6, 9, 12, 15, 18, 21, 24];
    for (const th of tickHours) {
      const tx = th === 24 ? padL + plotW - 6 : th === 0 ? padL + 6 : xAtContHour(th);
      ctx.fillText(String(th).padStart(2, '0'), tx, yHistBot + 4);
    }

    ctx.restore();
  }

  /* ==================== CITY BLUEPRINT & GEOJSON FOOTPRINT I/O (M14) ==================== */
  _setBlueprintOpen(open) {
    this.blueprintOpen = Boolean(open);
    const drawer = document.getElementById('blueprint-drawer');
    const btnDock = document.getElementById('btn-blueprint-io');
    const btnMob = document.getElementById('btn-blueprint-mobile');
    if (drawer) drawer.classList.toggle('visible', this.blueprintOpen);
    for (const btn of [btnDock, btnMob]) {
      if (!btn) continue;
      btn.classList.toggle('active', this.blueprintOpen);
      btn.setAttribute('aria-expanded', String(this.blueprintOpen));
    }

    if (this.blueprintOpen) {
      if (this.roiOpen) this._setRoiOpen(false);
      if (this.missionsOpen) this._setMissionsOpen(false);
      if (this.diurnalOpen) this._setDiurnalOpen(false);
      if (this.sliceOpen) this._setSliceOpen(false);
      if (window.innerWidth < 768 && this._setPanelCollapsed) {
        this._setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', true);
        this._setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', true);
      }
      this._updateBlueprintMeta();
    }
  }

  _updateBlueprintMeta() {
    const el = document.getElementById('bp-active-meta');
    if (!el) return;
    const lat = this.solver.latitude;
    const latStr = `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}`;
    const label = (this.currentCityMeta && this.currentCityMeta.shortName) || 'City';
    el.textContent = `${label} · ${latStr}`;
    el.title = `${this.currentCityMeta.name} (${this.solver.nx}×${this.solver.ny}, Lat ${lat.toFixed(2)}°)`;
  }

  _setBlueprintStatus(text, tone = 'neutral') {
    const el = document.getElementById('bp-status');
    if (!el) return;
    el.textContent = text;
    el.className = `bp-status ${tone}`;
  }

  _downloadTextFile(filename, text, mimeType) {
    const blob = new Blob([text], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  _slugCityName() {
    const base = (this.currentCityMeta && this.currentCityMeta.id) || 'city';
    return base.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
  }

  _downloadBlueprintJSON() {
    const json = exportBlueprintJSON(this.solver, {
      id: this.currentCityMeta.id,
      name: this.currentCityMeta.name,
      shortName: this.currentCityMeta.shortName,
      tagline: this.currentCityMeta.tagline,
      palette: this.currentCityMeta.palette,
      routeEnabled: this.routeEnabled,
      routeStart: this.routeStart,
      routeEnd: this.routeEnd,
      baselineSolver: this.baselineSolver,
      includeBaseline: this.hasSculpted,
      pretty: true,
    });
    const filename = `aerothermal-${this._slugCityName()}-blueprint.json`;
    this._downloadTextFile(filename, json, 'application/json');
    const kb = (json.length / 1024).toFixed(1);
    this._setBlueprintStatus(`Exported ${filename} (${kb} KB · lossless full city state + A/B route).`, 'ok');
  }

  _downloadGeoJSON() {
    const geo = exportGeoJSON(this.solver, {
      name: this.currentCityMeta.name,
      originLon: this.currentCityMeta.originLon ?? 0.0,
      originLat: this.solver.latitude,
      pretty: true,
    });
    const filename = `aerothermal-${this._slugCityName()}.geojson`;
    this._downloadTextFile(filename, geo, 'application/geo+json');
    const kb = (geo.length / 1024).toFixed(1);
    this._setBlueprintStatus(`Exported ${filename} (${kb} KB · WGS84 building footprints & interventions).`, 'ok');
  }

  _handleBlueprintFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      this._importRawFileText(String(reader.result || ''), file.name);
    };
    reader.onerror = () => {
      this._setBlueprintStatus(`Could not read "${file.name}". Please try another file.`, 'error');
    };
    reader.readAsText(file);
  }

  _importRawFileText(rawText, filename = 'imported.json') {
    const baseName = filename.replace(/\.(geo)?json$/i, '').replace(/[_-]+/g, ' ').trim() || 'Imported City';
    const result = importCityFile(rawText, {
      nx: this.solver.nx,
      ny: this.solver.ny,
      targetNx: this.solver.nx,
      targetNy: this.solver.ny,
      name: baseName,
    });
    if (!result.ok) {
      this._setBlueprintStatus(`Import failed (${result.code}): ${result.error}`, 'error');
      return result;
    }
    this.activeSampleId = null;
    this._applyImportedCity(result, { sourceLabel: filename });
    return result;
  }

  loadSampleGeoJSON(sampleId) {
    const fc = getSampleGeoJSON(sampleId);
    if (!fc) {
      this._setBlueprintStatus(`Unknown sample district "${sampleId}".`, 'error');
      return null;
    }
    const result = importGeoJSON(fc, { nx: this.solver.nx, ny: this.solver.ny });
    if (!result.ok) {
      this._setBlueprintStatus(`Sample load failed: ${result.error}`, 'error');
      return result;
    }
    this.activeSampleId = sampleId;
    this._applyImportedCity(result, { sourceLabel: `${result.layout.name} (Sample GeoJSON)` });
    return result;
  }

  _applyImportedCity(result, { statusText = null, resetScenario = false } = {}) {
    this.activeMissionId = null;
    this.activeMissionEval = null;
    this.renderer.missionZone = null;
    const layout = result.layout;
    this.climateScenario = resetScenario ? 'summer' : layout.climateScenario || 'summer';

    // Store clean copy for Reset button
    this.customLoadedLayout = {
      kind: result.kind,
      layout: {
        ...layout,
        buildingHeight: new Float32Array(layout.buildingHeight),
        roofType: new Uint8Array(layout.roofType),
        groundType: new Uint8Array(layout.groundType),
        canopyType: new Uint8Array(layout.canopyType),
        baseClimate: layout.baseClimate ? { ...layout.baseClimate } : null,
      },
      route: result.route ? { ...result.route } : null,
      stats: result.stats ? { ...result.stats } : null,
      geoMeta: result.geoMeta ? { ...result.geoMeta } : null,
    };

    this.currentCityMeta = {
      id: layout.id,
      name: layout.name,
      shortName: layout.shortName || layout.name,
      tagline: layout.tagline || '',
      palette: layout.palette || null,
      originLon: (result.geoMeta && Number.isFinite(result.geoMeta.centroidLon)) ? result.geoMeta.centroidLon : 0.0,
    };

    this.solver.loadLayout(layout);
    if (resetScenario) {
      this.solver.setClimateScenario('summer', { resetFlow: true });
    }
    this.solver.warmup(84);

    if (result.baseline && !resetScenario) {
      const baseLayout = {
        ...layout,
        buildingHeight: result.baseline.buildingHeight,
        roofType: result.baseline.roofType,
        groundType: result.baseline.groundType,
        canopyType: result.baseline.canopyType,
      };
      this.baselineSolver.loadLayout(baseLayout);
      this.baselineSolver.warmup(84);
      this.hasSculpted = true;
    } else {
      this.baselineSolver.loadLayout(layout);
      if (resetScenario) {
        this.baselineSolver.setClimateScenario('summer', { resetFlow: true });
      }
      this._copySolverFields(this.solver, this.baselineSolver);
      this.hasSculpted = false;
    }

    if (layout.palette) {
      this.renderer.setPalette(layout.palette);
    }
    const activeAlt = this.renderer.options.altitude || 'street';
    this.renderer.streamlines.reset(this.solver, activeAlt);
    this.renderer.baselineStreamlines.reset(this.baselineSolver, activeAlt);
    this.renderer.plumes.reset(this.solver);
    this.renderer.baselinePlumes.reset(this.baselineSolver);
    this.renderer.aqiWisps.reset(this.solver);
    this.renderer.baselineAqiWisps.reset(this.baselineSolver);
    this.renderer.mistWisps.reset(this.solver);
    this.renderer.baselineMistWisps.reset(this.baselineSolver);

    this.undoStack = [];

    // Restore saved Cool Path A/B endpoints or snap clean walkable defaults
    const importedRoute = result.route || {};
    if (importedRoute.start && importedRoute.end) {
      this.routeStart = snapToNearestWalkable(this.solver, importedRoute.start.x, importedRoute.start.y) || importedRoute.start;
      this.routeEnd = snapToNearestWalkable(this.solver, importedRoute.end.x, importedRoute.end.y) || importedRoute.end;
      if (importedRoute.enabled !== undefined) {
        this._setRouteMode(Boolean(importedRoute.enabled));
      } else if (this.routeEnabled) {
        this._recomputeRoutes();
      }
    } else {
      const defRoute = getDefaultRouteEndpoints(layout.id, this.solver);
      this.routeStart = defRoute.start;
      this.routeEnd = defRoute.end;
      if (this.routeEnabled) {
        this._recomputeRoutes();
      }
    }
    this._setRoutePlaceTarget(null);

    // Sync HUD pills, sliders, climate, diurnal, and KPIs
    document.querySelectorAll('.preset-btn').forEach((btn) => btn.classList.remove('active'));
    document.querySelectorAll('.bp-sample-card').forEach((card) => {
      card.classList.toggle('active', Boolean(this.activeSampleId && card.dataset.sample === this.activeSampleId));
    });
    document.getElementById('wind-speed-slider').value = this.solver.windSpeedMs.toFixed(1);
    document.getElementById('wind-speed-val').textContent = `${this.solver.windSpeedMs.toFixed(1)} m/s`;
    this._updateWindRoseUI(this.solver.windDirDeg);
    document.getElementById('solar-slider').value = this.solver.solarHour.toFixed(2);
    this._syncTrafficUI();
    this._syncHumidityUI();
    this._updateClimateUI();
    this._updateSolarTelemetryUI();
    this._updateBlueprintMeta();
    this._invalidateDiurnal(true);
    this._updateKPIs();
    this._updateLegend(true);

    if (statusText) {
      this._setBlueprintStatus(statusText, 'ok');
    } else {
      const st = result.stats || {};
      const latStr = `${Math.abs(layout.latitude).toFixed(2)}°${layout.latitude >= 0 ? 'N' : 'S'}`;
      const detail =
        result.kind === 'geojson'
          ? `Rasterized ${layout.name}: ${st.buildingCells || 0} bld cells (max ${st.maxBuildingHeightM || 0}m), ${st.treeCells || 0} trees, ${st.waterCells || 0} water · Lat ${latStr}.`
          : `Restored Blueprint "${layout.name}": ${st.buildingCells || 0} bld cells, ${st.treeCells || 0} trees, ${st.greenRoofCells || 0} green roofs · Lat ${latStr}.`;
      this._setBlueprintStatus(detail, 'ok');
    }
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  /* ==================== 2D VERTICAL CANYON SLICE INSPECTOR (M15) ==================== */
  _setSliceOpen(open) {
    this.sliceOpen = Boolean(open);
    this.renderer.options.showSlice = this.sliceOpen;
    const drawer = document.getElementById('slice-drawer');
    const btnDock = document.getElementById('btn-canyon-slice');
    const btnMob = document.getElementById('btn-slice-mobile');
    if (drawer) drawer.classList.toggle('visible', this.sliceOpen);
    for (const btn of [btnDock, btnMob]) {
      if (!btn) continue;
      btn.classList.toggle('active', this.sliceOpen);
      btn.setAttribute('aria-expanded', String(this.sliceOpen));
    }
    document.body.classList.toggle('slice-open', this.sliceOpen);

    if (this.sliceOpen) {
      if (this.roiOpen) this._setRoiOpen(false);
      if (this.missionsOpen) this._setMissionsOpen(false);
      if (this.diurnalOpen) this._setDiurnalOpen(false);
      if (this.blueprintOpen) this._setBlueprintOpen(false);
      if (window.innerWidth < 768 && this._setPanelCollapsed) {
        this._setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', true);
        this._setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', true);
      }
      this._syncSliceControlsUI();
      this._refreshCanyonSlice();
    } else {
      this.sliceHover = null;
    }
  }

  _setSliceAxis(axis) {
    const nextAxis = axis === 'y' ? 'y' : 'x';
    if (nextAxis !== this.sliceAxis) {
      this.sliceAxis = nextAxis;
      const maxIdx = nextAxis === 'x' ? this.solver.ny - 1 : this.solver.nx - 1;
      this.sliceIndex = Math.floor((maxIdx + 1) * 0.5);
      this.sliceHover = null;
    }
    this._syncSliceControlsUI();
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  _setSliceIndex(idx) {
    const maxIdx = this.sliceAxis === 'x' ? this.solver.ny - 1 : this.solver.nx - 1;
    this.sliceIndex = clamp(Math.round(idx), 0, maxIdx);
    this._syncSliceControlsUI();
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
  }

  _syncSliceControlsUI() {
    const maxIdx = this.sliceAxis === 'x' ? this.solver.ny - 1 : this.solver.nx - 1;
    this.sliceIndex = clamp(this.sliceIndex, 0, maxIdx);
    this.renderer.sliceConfig = {
      axis: this.sliceAxis,
      index: this.sliceIndex,
      zMaxM: SLICE_MAX_ALTITUDE_M,
    };

    document.querySelectorAll('#slice-axis-group .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.axis === this.sliceAxis);
    });

    const slider = document.getElementById('slice-pos-slider');
    if (slider) {
      slider.min = '0';
      slider.max = String(maxIdx);
      slider.value = String(this.sliceIndex);
    }

    const posLbl = document.getElementById('slice-pos-lbl');
    if (posLbl) {
      const posM = Math.round((this.sliceIndex + 0.5) * this.solver.cellSizeM);
      posLbl.textContent = this.sliceAxis === 'x' ? `Y = ${posM}m` : `X = ${posM}m`;
      posLbl.title =
        this.sliceAxis === 'x'
          ? `East–West transect along row ${this.sliceIndex} (Y = ${posM}m)`
          : `North–South transect along col ${this.sliceIndex} (X = ${posM}m)`;
    }
  }

  _refreshCanyonSlice() {
    this.sliceData = computeVerticalCanyonSlice(this.solver, {
      axis: this.sliceAxis,
      index: this.sliceIndex,
      zMaxM: SLICE_MAX_ALTITUDE_M,
    });
    this._updateSliceKPIs();
    this._updateSliceProbeReadout();
    this._renderCanyonSlice();
  }

  _updateSliceKPIs() {
    if (!this.sliceData) return;
    const s = this.sliceData.summary;
    const roofEl = document.getElementById('slice-kpi-roof');
    const stEl = document.getElementById('slice-kpi-street');
    const upEl = document.getElementById('slice-kpi-up');
    const downEl = document.getElementById('slice-kpi-down');
    const tempEl = document.getElementById('slice-kpi-temp');

    if (roofEl) roofEl.textContent = `Roof ${s.meanRoofSpeed.toFixed(1)} m/s`;
    if (stEl) stEl.textContent = `Street ${s.meanStreetSpeed.toFixed(1)} m/s`;
    if (upEl) upEl.textContent = `Up ↑+${Math.max(0, s.maxUpdraft).toFixed(2)} m/s`;
    if (downEl) downEl.textContent = `Down ↓${Math.min(0, s.minDowndraft).toFixed(2)} m/s`;
    if (tempEl) {
      tempEl.textContent = `Air ${formatTemp(s.minAirTemp, this.unit)}..${formatTemp(s.maxAirTemp, this.unit)}`;
    }
  }

  _probeFromSlicePointer(ev) {
    const canvas = document.getElementById('slice-canvas');
    if (!canvas || !this._sliceChartGeom || !this.sliceData) return null;
    const rect = canvas.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    const { padL, padT, plotW, plotH } = this._sliceChartGeom;
    if (px < padL || px > padL + plotW || py < padT || py > padT + plotH) return null;

    const uFrac = clamp((px - padL) / plotW, 0, 1);
    const vFrac = clamp(1.0 - (py - padT) / plotH, 0, 1);
    return {
      sCoord: uFrac * (this.sliceData.ns - 1),
      zM: vFrac * this.sliceData.zMaxM,
    };
  }

  _updateSliceProbeReadout() {
    const el = document.getElementById('slice-probe-readout');
    if (!el || !this.sliceData) return;

    const sl = this.sliceData;
    const axisTag = sl.axis === 'x' ? `E–W · Y=${Math.round(sl.positionM)}m` : `N–S · X=${Math.round(sl.positionM)}m`;
    if (!this.sliceHover) {
      el.textContent = `${axisTag} · ${sl.summary.canyonCount} canyons · Hover profile to probe`;
      return;
    }

    const { sCoord, zM } = this.sliceHover;
    const sDistM = Math.round(sCoord * sl.cellSizeM);
    const sIdx = clamp(Math.round(sCoord), 0, sl.ns - 1);
    const sample = sampleSliceField(sl, sCoord, zM);

    if (sample.solid) {
      const bH = Math.round(sl.buildingHeight[sIdx]);
      const rLbl = sl.roofType[sIdx] === ROOF.GREEN_ROOF ? 'Green Roof' : 'Building';
      el.textContent = `s=${sDistM}m · z=${Math.round(zM)}m · Solid ${rLbl} (H=${bH}m)`;
      return;
    }

    const uSign = sample.uPar >= 0 ? '+' : '';
    const wSign = sample.wVel >= 0 ? '+' : '';
    const sunTag = !sl.solar.isDay ? 'Night' : sample.shade > 0.45 ? 'Shaded' : 'Sunlit';
    el.textContent = `s=${sDistM}m · z=${Math.round(zM)}m · Air ${formatTemp(sample.airTemp, this.unit)} · u∥ ${uSign}${sample.uPar.toFixed(1)} · w ${wSign}${sample.wVel.toFixed(2)} m/s · ${sunTag}`;
  }

  _renderCanyonSlice() {
    if (!this.sliceOpen || !this.sliceData) return;
    const canvas = document.getElementById('slice-canvas');
    if (!canvas) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 60 || h < 50) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const padL = 34;
    const padR = 12;
    const padT = 10;
    const padB = 20;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(36, h - padT - padB);
    this._sliceChartGeom = { padL, padR, padT, padB, plotW, plotH };

    const sl = this.sliceData;
    const { ns, nz, zMaxM, cellSizeM, buildingHeight, roofType, groundType, canopyType } = sl;
    const xForS = (s) => padL + (s / Math.max(ns - 1, 1)) * plotW;
    const xForCellEdge = (sEdge) => padL + (sEdge / ns) * plotW;
    const yForZ = (zM) => padT + plotH - (clamp(zM, 0, zMaxM) / zMaxM) * plotH;

    // 1. Continuous 2D Thermal Air-Temperature & Buoyancy Heat-Plume Field T(s, z) + Shadow Wedge
    const texW = ns * 2;
    const texH = nz * 2;
    if (this._sliceFieldCanvas.width !== texW || this._sliceFieldCanvas.height !== texH) {
      this._sliceFieldCanvas.width = texW;
      this._sliceFieldCanvas.height = texH;
      this._sliceFieldImg = this._sliceFieldCtx.createImageData(texW, texH);
    }
    const img = this._sliceFieldImg;
    const data = img.data;
    const amb = sl.ambientTempC;

    for (let py = 0; py < texH; py++) {
      // py = 0 is top (z = zMaxM), py = texH - 1 is bottom (z = 0)
      const zNorm = 1.0 - (py + 0.5) / texH;
      const zF = zNorm * (nz - 1);
      const z0 = clamp(Math.floor(zF), 0, nz - 1);
      const z1 = Math.min(z0 + 1, nz - 1);
      const fz = clamp(zF - z0, 0, 1);

      for (let px = 0; px < texW; px++) {
        const sNorm = (px + 0.5) / texW;
        const sF = sNorm * (ns - 1);
        const s0 = clamp(Math.floor(sF), 0, ns - 1);
        const s1 = Math.min(s0 + 1, ns - 1);
        const fs = clamp(sF - s0, 0, 1);

        const i00 = z0 * ns + s0;
        const i10 = z0 * ns + s1;
        const i01 = z1 * ns + s0;
        const i11 = z1 * ns + s1;

        const tVal =
          (sl.airTemp[i00] * (1 - fs) + sl.airTemp[i10] * fs) * (1 - fz) +
          (sl.airTemp[i01] * (1 - fs) + sl.airTemp[i11] * fs) * fz;
        const anom = tVal - amb;
        const shVal =
          (sl.shade[i00] * (1 - fs) + sl.shade[i10] * fs) * (1 - fz) +
          (sl.shade[i01] * (1 - fs) + sl.shade[i11] * fs) * fz;

        // Combine regime UTCI color with vivid buoyancy heat-plume / cool-pocket contrast
        const baseRGB = sampleUtciRGB(tVal);
        let r = 10 + baseRGB[0] * 0.28;
        let g = 18 + baseRGB[1] * 0.30;
        let b = 34 + baseRGB[2] * 0.32;

        if (anom > 0.15) {
          // Rising warm heat dome: amber -> solar orange -> vivid crimson
          const k = clamp((anom - 0.15) / 5.2, 0, 1);
          const hotR = 248;
          const hotG = 166 - k * 116;
          const hotB = 42 + k * 28;
          const mix = 0.22 + 0.66 * Math.pow(k, 0.72);
          r = r * (1 - mix) + hotR * mix;
          g = g * (1 - mix) + hotG * mix;
          b = b * (1 - mix) + hotB * mix;
        } else if (anom < -0.15) {
          // Cool shaded pocket / evaporative mist pool: crisp cyan-emerald
          const k = clamp((-anom - 0.15) / 4.2, 0, 1);
          const coolR = 16 + k * 24;
          const coolG = 178 + k * 42;
          const coolB = 202 + k * 46;
          const mix = 0.22 + 0.62 * Math.pow(k, 0.78);
          r = r * (1 - mix) + coolR * mix;
          g = g * (1 - mix) + coolG * mix;
          b = b * (1 - mix) + coolB * mix;
        }

        // Subtle crisp isotherm contour lines every 1.5°C
        const isoPhase = Math.abs((((tVal % 1.5) + 1.5) % 1.5) - 0.75);
        if (isoPhase > 0.69) {
          r = r * 0.82 + 245 * 0.18;
          g = g * 0.82 + 250 * 0.18;
          b = b * 0.82 + 255 * 0.18;
        }

        // 3D Shadow Wedge darkening (cool blue-indigo shade slicing into canyon!)
        if (shVal > 0.25) {
          const shDark = clamp((shVal - 0.25) / 0.75, 0, 1) * (sl.solar.isDay ? 0.40 : 0.24);
          r *= 1.0 - shDark * 1.1;
          g *= 1.0 - shDark * 0.94;
          b *= 1.0 - shDark * 0.64;
        }

        // Gentle sky darkening at top of boundary layer (55..75m)
        const skyFade = clamp((zNorm - 0.68) / 0.32, 0, 1) * 0.28;
        r *= 1.0 - skyFade;
        g *= 1.0 - skyFade * 0.88;
        b *= 1.0 - skyFade * 0.55;

        const off = (py * texW + px) * 4;
        data[off] = clamp(Math.round(r), 0, 255);
        data[off + 1] = clamp(Math.round(g), 0, 255);
        data[off + 2] = clamp(Math.round(b), 0, 255);
        data[off + 3] = 255;
      }
    }
    this._sliceFieldCtx.putImageData(img, 0, 0);

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this._sliceFieldCanvas, padL, padT, plotW, plotH);

    // 2. Horizontal Altitude Reference Lines (15m Mid-Canyon, 35m Rooftop, 55m ABL)
    ctx.strokeStyle = 'rgba(148, 179, 214, 0.17)';
    ctx.lineWidth = 0.9;
    ctx.setLineDash([3, 4]);
    for (const zRef of [15, 35, 55]) {
      const yy = yForZ(zRef);
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + plotW, yy);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 3. Live Solar Sun-Ray Shadow Angle Lines Slicing Into the Canyon
    if (this.sliceShowSunRays && sl.solar.isDay) {
      const { rayDirS, rayDirZ } = sl.solar;
      // Convert direction (ds_meters, dz_meters) into pixel step per meter of ray travel
      const pxPerMeterX = plotW / (ns * cellSizeM);
      const pxPerMeterY = plotH / zMaxM;
      const dS = rayDirS; // meters horizontal per meter ray
      const dZ = rayDirZ; // negative meters vertical per meter ray

      ctx.save();
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.34)';
      ctx.lineWidth = 1.15;
      ctx.setLineDash([5, 4]);

      const raySpacingM = 28;
      const totalM = ns * cellSizeM;
      const extraSpan = Math.abs(dS / Math.min(dZ, -0.15)) * zMaxM;
      const startM = dS >= 0 ? -extraSpan : 0;
      const endM = dS >= 0 ? totalM : totalM + extraSpan;

      for (let s0M = startM; s0M <= endM; s0M += raySpacingM) {
        // March downward from top of slice (z = zMaxM) until hitting ground or building silhouette
        let curSM = s0M;
        let curZ = zMaxM;
        const stepM = 1.8;
        let started = false;
        let xStart = 0;
        let yStart = 0;
        let xEnd = 0;
        let yEnd = 0;

        for (let iter = 0; iter < 160; iter++) {
          if (curSM >= 0 && curSM <= totalM && curZ >= 0 && curZ <= zMaxM) {
            const cellS = clamp(Math.floor(curSM / cellSizeM), 0, ns - 1);
            const bH = buildingHeight[cellS];
            const px = padL + curSM * pxPerMeterX;
            const py = padT + plotH - curZ * pxPerMeterY;

            if (!started) {
              started = true;
              xStart = px;
              yStart = py;
            }
            if (curZ <= bH) {
              xEnd = px;
              yEnd = padT + plotH - bH * pxPerMeterY;
              break;
            }
            xEnd = px;
            yEnd = py;
          }
          curSM += dS * stepM;
          curZ += dZ * stepM;
          if (curZ < 0) break;
        }

        if (started && Math.hypot(xEnd - xStart, yEnd - yStart) > 8) {
          ctx.beginPath();
          ctx.moveTo(xStart, yStart);
          ctx.lineTo(xEnd, yEnd);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 4. 2D Canyon Vortex Recirculation & Skimming-Flow Streamlines
    if (this.sliceShowVortex && sl.streamlines.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const line of sl.streamlines) {
        const pts = line.points;
        if (!pts || pts.length < 3) continue;

        let strokeCol;
        let lineW;
        if (line.kind === 'vortex') {
          strokeCol = 'rgba(52, 211, 153, 0.84)';
          lineW = 1.65;
        } else if (line.kind === 'plume') {
          strokeCol = 'rgba(251, 146, 60, 0.80)';
          lineW = 1.5;
        } else {
          strokeCol = 'rgba(103, 232, 249, 0.56)';
          lineW = 1.25;
        }

        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = lineW;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const sx = xForS(pts[i].s);
          const sy = yForZ(pts[i].z);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        // Crisp directional chevron near midpoint & leading tip of each streamline
        const chevs = line.kind === 'vortex' ? [Math.floor(pts.length * 0.5), pts.length - 1] : [pts.length - 1];
        for (const ci of chevs) {
          if (ci < 1 || ci >= pts.length) continue;
          const a = pts[ci - 1];
          const b = pts[ci];
          const ax = xForS(a.s);
          const ay = yForZ(a.z);
          const bx = xForS(b.s);
          const by = yForZ(b.z);
          if (Math.hypot(bx - ax, by - ay) < 1.2) continue;
          const ang = Math.atan2(by - ay, bx - ax);
          const sz = line.kind === 'vortex' ? 4.4 : 3.8;
          ctx.fillStyle = strokeCol;
          ctx.beginPath();
          ctx.moveTo(bx + Math.cos(ang) * 1.2, by + Math.sin(ang) * 1.2);
          ctx.lineTo(bx - Math.cos(ang - 0.58) * sz, by - Math.sin(ang - 0.58) * sz);
          ctx.lineTo(bx - Math.cos(ang + 0.58) * sz, by - Math.sin(ang + 0.58) * sz);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 5. 2D Vertical Wind Vector Arrows (u_||(s, z), w(s, z)) strictly outside solid buildings
    if (this.sliceShowVectors) {
      const colCount = w < 420 ? 13 : 18;
      const rowCount = 7;
      ctx.save();
      ctx.lineCap = 'round';

      for (let r = 0; r < rowCount; r++) {
        const zM = ((r + 0.55) / rowCount) * (zMaxM - 4) + 2.0;
        for (let c = 0; c < colCount; c++) {
          const sCoord = ((c + 0.5) / colCount) * (ns - 1);
          const v = sampleSliceField(sl, sCoord, zM);
          if (v.solid || v.speed < 0.14) continue;

          const cx = xForS(sCoord);
          const cy = yForZ(zM);

          // Visual vector angle exaggerates vertical w slightly (2.4x) so updrafts & canyon rolls read unmistakably
          const vx = v.uPar;
          const vy = -v.wVel * 2.4;
          const vMag = Math.hypot(vx, vy);
          if (vMag < 0.05) continue;

          const lenPx = clamp(5.5 + v.speed * 1.45, 6.0, 15.5);
          const nxDir = vx / vMag;
          const nyDir = vy / vMag;
          const x0 = cx - nxDir * lenPx * 0.45;
          const y0 = cy - nyDir * lenPx * 0.45;
          const x1 = cx + nxDir * lenPx * 0.55;
          const y1 = cy + nyDir * lenPx * 0.55;

          let col;
          if (v.wVel > 0.24) col = 'rgba(253, 186, 116, 0.92)'; // Buoyant thermal updraft
          else if (v.wVel < -0.18) col = 'rgba(56, 189, 248, 0.92)'; // Windward downwash / cool sink
          else col = 'rgba(226, 244, 255, 0.78)'; // Horizontal skimming flow

          ctx.strokeStyle = col;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();

          const ang = Math.atan2(nyDir, nxDir);
          const headSz = 3.5;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(x1 + nxDir * 1.0, y1 + nyDir * 1.0);
          ctx.lineTo(x1 - Math.cos(ang - 0.58) * headSz, y1 - Math.sin(ang - 0.58) * headSz);
          ctx.lineTo(x1 - Math.cos(ang + 0.58) * headSz, y1 - Math.sin(ang + 0.58) * headSz);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 6. Exact Architectural Building Silhouettes, Rooftop Green Roofs, Trees & Shade Sails
    const cellPxW = plotW / ns;
    const groundY = padT + plotH;

    // 6a. Street-level ground material strip along z = 0m
    for (let is = 0; is < ns; is++) {
      if (buildingHeight[is] > 0) continue;
      const gx0 = xForCellEdge(is);
      const gType = groundType[is];
      let gCol = '#2a2f3a';
      if (gType === GROUND.CONCRETE) gCol = '#68707c';
      else if (gType === GROUND.COOL_LIMESTONE) gCol = '#e5decb';
      else if (gType === GROUND.WATER_PLAZA) gCol = '#22d3ee';
      else if (gType === GROUND.GRASS_PARK) gCol = '#34d399';
      ctx.fillStyle = gCol;
      ctx.fillRect(gx0, groundY - 3.2, cellPxW + 0.6, 3.2);
    }

    // 6b. Oak Tree Canopy Domes & Tensile Shade Sails in Elevation
    for (let is = 0; is < ns; is++) {
      if (buildingHeight[is] > 0) continue;
      const cType = canopyType[is];
      if (cType === CANOPY.NONE) continue;
      const cx = xForCellEdge(is + 0.5);

      if (cType === CANOPY.OAK_TREE) {
        const yBase = groundY - 2;
        const yCrownBot = yForZ(4.8);
        const yCrownTop = yForZ(11.5);
        const crownR = Math.max(3.6, Math.min(cellPxW * 0.85, (yCrownBot - yCrownTop) * 0.62));
        const crownCy = (yCrownBot + yCrownTop) * 0.52;

        // Trunk
        ctx.strokeStyle = '#785038';
        ctx.lineWidth = Math.max(1.3, cellPxW * 0.16);
        ctx.beginPath();
        ctx.moveTo(cx, yBase);
        ctx.lineTo(cx, crownCy + crownR * 0.35);
        ctx.stroke();

        // Layered emerald foliage dome
        ctx.fillStyle = 'rgba(16, 128, 82, 0.92)';
        ctx.beginPath();
        ctx.arc(cx, crownCy, crownR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(52, 211, 153, 0.85)';
        ctx.beginPath();
        ctx.arc(cx - crownR * 0.18, crownCy - crownR * 0.22, crownR * 0.65, 0, Math.PI * 2);
        ctx.fill();
      } else if (cType === CANOPY.SHADE_SAIL) {
        const x0 = xForCellEdge(is + 0.08);
        const x1 = xForCellEdge(is + 0.92);
        const yMast = yForZ(6.5);
        const yDip = yForZ(5.4);

        // Slender vertical masts
        ctx.strokeStyle = 'rgba(186, 198, 214, 0.72)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0, groundY - 2);
        ctx.lineTo(x0, yMast);
        ctx.moveTo(x1, groundY - 2);
        ctx.lineTo(x1, yMast);
        ctx.stroke();

        // Curved tensile cream-gold sail canopy
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(x0, yMast);
        ctx.quadraticCurveTo((x0 + x1) * 0.5, yDip, x1, yMast);
        ctx.stroke();
      }
    }

    // 6c. Exact Building Silhouette Cross-Sections + Structural Floor Lines + Living Green Roofs
    for (let is = 0; is < ns; is++) {
      const bH = buildingHeight[is];
      if (bH <= 0) continue;
      const bx = xForCellEdge(is);
      const bTopY = yForZ(Math.min(bH, zMaxM));
      const rectH = groundY - bTopY;

      const bGrad = ctx.createLinearGradient(0, bTopY, 0, groundY);
      bGrad.addColorStop(0, '#1e2c44');
      bGrad.addColorStop(1, '#0e1626');
      ctx.fillStyle = bGrad;
      ctx.fillRect(bx, bTopY, cellPxW + 0.55, rectH);

      // Subtle architectural floor slab ticks every 6m
      ctx.strokeStyle = 'rgba(148, 179, 214, 0.14)';
      ctx.lineWidth = 0.7;
      for (let zFl = 6; zFl < Math.min(bH, zMaxM) - 2; zFl += 6) {
        const yFl = yForZ(zFl);
        ctx.beginPath();
        ctx.moveTo(bx + 0.8, yFl);
        ctx.lineTo(bx + cellPxW - 0.8, yFl);
        ctx.stroke();
      }

      // Exposed vertical left/right cutaway edges
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.45)';
      ctx.lineWidth = 1;
      if (is === 0 || buildingHeight[is - 1] < bH) {
        const yStop = is > 0 ? yForZ(Math.min(buildingHeight[is - 1], zMaxM)) : groundY;
        ctx.beginPath();
        ctx.moveTo(bx, bTopY);
        ctx.lineTo(bx, yStop);
        ctx.stroke();
      }
      if (is === ns - 1 || buildingHeight[is + 1] < bH) {
        const yStop = is < ns - 1 ? yForZ(Math.min(buildingHeight[is + 1], zMaxM)) : groundY;
        ctx.beginPath();
        ctx.moveTo(bx + cellPxW, bTopY);
        ctx.lineTo(bx + cellPxW, yStop);
        ctx.stroke();
      }

      // Roof parapet cap: Living Green Roof vs standard dark architectural parapet
      if (roofType[is] === ROOF.GREEN_ROOF) {
        ctx.fillStyle = '#22c55e';
        ctx.fillRect(bx, bTopY - 2.6, cellPxW + 0.55, 3.2);
        ctx.fillStyle = '#86efac';
        ctx.beginPath();
        ctx.arc(bx + cellPxW * 0.5, bTopY - 2.6, Math.max(1.4, cellPxW * 0.28), Math.PI, 0);
        ctx.fill();
      } else {
        ctx.strokeStyle = 'rgba(165, 243, 252, 0.72)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(bx, bTopY);
        ctx.lineTo(bx + cellPxW + 0.4, bTopY);
        ctx.stroke();
      }
    }

    // 7. Solar Elevation Badge inside top-right corner of plot
    if (this.sliceShowSunRays) {
      const badgeTxt = sl.solar.isDay
        ? `☀ El ${sl.solar.elevationDeg.toFixed(0)}° · Az ${sl.solar.azimuthDeg.toFixed(0)}°`
        : '☾ Night · No Direct Sun';
      ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(badgeTxt).width + 10;
      const bx = padL + plotW - tw - 5;
      const by = padT + 4;
      ctx.fillStyle = 'rgba(7, 13, 24, 0.78)';
      ctx.strokeStyle = sl.solar.isDay ? 'rgba(251, 191, 36, 0.5)' : 'rgba(129, 140, 248, 0.42)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(bx, by, tw, 15, 4) : ctx.rect(bx, by, tw, 15);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = sl.solar.isDay ? '#fde68a' : '#c7d2fe';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeTxt, bx + tw * 0.5, by + 7.8);
    }

    // 8. Interactive Crosshair Probe Overlay
    if (this.sliceHover) {
      const hx = xForS(this.sliceHover.sCoord);
      const hy = yForZ(this.sliceHover.zM);
      ctx.save();
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.65)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, groundY);
      ctx.moveTo(padL, hy);
      ctx.lineTo(padL + plotW, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.arc(hx, hy, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#07101f';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // end plot clip

    // 9. Plot Frame Border & Crisp Y (Altitude 0..75m) + X (Distance) Axis Labels
    ctx.strokeStyle = 'rgba(148, 179, 214, 0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);

    ctx.fillStyle = 'rgba(152, 171, 196, 0.86)';
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const zTick of [0, 15, 35, 55, 75]) {
      if (zTick > zMaxM) continue;
      const yy = yForZ(zTick);
      ctx.fillText(`${zTick}m`, padL - 4, yy);
    }

    ctx.textBaseline = 'top';
    const startCard = sl.axis === 'x' ? 'W' : 'N';
    const endCard = sl.axis === 'x' ? 'E' : 'S';
    const totalM = Math.round(sl.lengthM);
    const xTicks = [0, 0.25, 0.5, 0.75, 1.0];
    for (let i = 0; i < xTicks.length; i++) {
      const f = xTicks[i];
      const tx = padL + f * plotW;
      const distM = Math.round(f * totalM);
      ctx.textAlign = i === 0 ? 'left' : i === xTicks.length - 1 ? 'right' : 'center';
      const lbl = i === 0 ? `${startCard} 0m` : i === xTicks.length - 1 ? `${distM}m ${endCard}` : `${distM}m`;
      ctx.fillStyle = i === 0 || i === xTicks.length - 1 ? '#67e8f9' : 'rgba(152, 171, 196, 0.80)';
      ctx.fillText(lbl, tx, groundY + 4);
    }

    ctx.restore();
  }

  /* ==================== GUIDED URBAN-COOLING MISSIONS & SCORED SCENARIOS (M19) ==================== */
  _setMissionsOpen(open) {
    this.missionsOpen = Boolean(open);
    const drawer = document.getElementById('missions-drawer');
    const btn = document.getElementById('btn-missions');
    if (drawer) drawer.classList.toggle('visible', this.missionsOpen);
    if (btn) {
      btn.classList.toggle('active', this.missionsOpen);
      btn.setAttribute('aria-expanded', String(this.missionsOpen));
    }

    if (this.missionsOpen) {
      if (this.roiOpen) this._setRoiOpen(false);
      if (this.diurnalOpen) this._setDiurnalOpen(false);
      if (this.blueprintOpen) this._setBlueprintOpen(false);
      if (this.sliceOpen) this._setSliceOpen(false);
      if (window.innerWidth < 768 && this._setPanelCollapsed) {
        this._setPanelCollapsed('sculptor-dock', 'btn-collapse-sculptor', true);
        this._setPanelCollapsed('atmo-panel', 'btn-collapse-atmo', true);
      }
      this._renderMissionList();
      this._renderMissionDetail();
    }
  }

  selectMission(missionId) {
    const mission = getMissionById(missionId);
    if (!mission) return;
    this.selectedMissionId = mission.id;
    this._renderMissionList();
    this._renderMissionDetail();
  }

  launchMission(missionId) {
    const mission = getMissionById(missionId);
    if (!mission) return null;

    this.selectedMissionId = mission.id;
    this.activeMissionId = mission.id;
    this.currentPresetId = mission.presetId;
    this.climateScenario = mission.climateScenario || 'summer';
    this.customLoadedLayout = null;
    this.activeSampleId = null;

    const setup = setupMissionScenario(mission, this.solver, this.baselineSolver, {
      warmupSteps: 76,
      copyFields: (src, dst) => this._copySolverFields(src, dst),
    });

    const preset = setup.preset;
    const presetLons = { phoenix: -112.074, manhattan: -73.984, mediterranean: -5.993, tokyo: 139.767 };
    this.currentCityMeta = {
      id: preset.id,
      name: preset.name,
      shortName: preset.shortName,
      tagline: preset.tagline,
      palette: preset.palette,
      originLon: presetLons[preset.id] ?? 0.0,
    };

    this.renderer.setPalette(preset.palette);
    this.renderer.missionZone = mission.focusZone || null;

    const activeAlt = this.renderer.options.altitude || 'street';
    this.renderer.streamlines.reset(this.solver, activeAlt);
    this.renderer.baselineStreamlines.reset(this.baselineSolver, activeAlt);
    this.renderer.plumes.reset(this.solver);
    this.renderer.baselinePlumes.reset(this.baselineSolver);
    this.renderer.aqiWisps.reset(this.solver);
    this.renderer.baselineAqiWisps.reset(this.baselineSolver);
    this.renderer.mistWisps.reset(this.solver);
    this.renderer.baselineMistWisps.reset(this.baselineSolver);

    this.undoStack = [];
    this.hasSculpted = false;

    this.routeStart = setup.routeStart;
    this.routeEnd = setup.routeEnd;
    this._setRoutePlaceTarget(null);
    if (mission.enableRoute) {
      this._setRouteMode(true);
    } else if (this.routeEnabled) {
      this._recomputeRoutes();
    }

    if (mission.budgetCapUSD && this._syncBudgetUI) {
      this._syncBudgetUI(mission.budgetCapUSD);
    }

    if (mission.recommendedLayer) {
      this._setLayer(mission.recommendedLayer);
    }

    // Sync HUD controls cleanly to launched mission environment
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === mission.presetId);
    });
    document.querySelectorAll('.bp-sample-card').forEach((card) => {
      card.classList.remove('active');
    });
    document.getElementById('wind-speed-slider').value = this.solver.windSpeedMs.toFixed(1);
    document.getElementById('wind-speed-val').textContent = `${this.solver.windSpeedMs.toFixed(1)} m/s`;
    this._updateWindRoseUI(this.solver.windDirDeg);
    document.getElementById('solar-slider').value = this.solver.solarHour.toFixed(2);
    this._syncTrafficUI();
    this._syncHumidityUI();
    this._updateClimateUI();
    this._updateSolarTelemetryUI();
    this._updateBlueprintMeta();
    this._invalidateDiurnal(true);
    this._updateKPIs();
    this._updateLegend(true);
    if (this.sliceOpen) {
      this._refreshCanyonSlice();
    }
    this._renderMissionList();
    this._renderMissionDetail();
    return this.activeMissionEval;
  }

  _updateMissionTelemetry(curStats = null, baseStats = null) {
    const badgeEl = document.getElementById('missions-btn-badge');
    if (!this.activeMissionId) {
      this.activeMissionEval = null;
      if (badgeEl) {
        const cleared = Object.values(this.missionProgress).filter((p) => p && p.completed).length;
        if (cleared > 0) {
          badgeEl.style.display = 'inline-block';
          badgeEl.textContent = `${cleared}/${listMissions().length}`;
          badgeEl.className = 'missions-btn-badge';
        } else {
          badgeEl.style.display = 'none';
        }
      }
      if (this.missionsOpen) {
        this._renderMissionDetail();
      }
      return;
    }

    const ev = evaluateMission(this.activeMissionId, this.solver, this.baselineSolver, {
      currentStats: curStats,
      baselineStats: baseStats,
      routeData: this.routeData,
      routeStart: this.routeStart,
      routeEnd: this.routeEnd,
      unit: this.unit,
      hasSculpted: this.hasSculpted,
    });
    this.activeMissionEval = ev;

    if (ev.completed) {
      const rec = recordMissionResult(this.activeMissionId, ev);
      this.missionProgress = rec.progress;
      if (rec.newlyCompleted || rec.isNewBest) {
        this._renderMissionList();
      }
    }

    if (badgeEl) {
      badgeEl.style.display = 'inline-block';
      if (ev.completed) {
        badgeEl.textContent = `${ev.grade} · ${ev.score}`;
        badgeEl.className = 'missions-btn-badge';
      } else {
        badgeEl.textContent = `${ev.passedTargetsCount}/${ev.totalTargetsCount}`;
        badgeEl.className = 'missions-btn-badge pending';
      }
    }

    if (this.missionsOpen) {
      this._renderMissionDetail();
    }
  }

  _renderMissionList() {
    const listEl = document.getElementById('mission-list');
    if (!listEl) return;
    const missions = listMissions();
    const clearedCount = missions.filter((m) => this.missionProgress[m.id]?.completed).length;

    const compBadge = document.getElementById('ms-completed-badge');
    if (compBadge) {
      compBadge.textContent = `${clearedCount} / ${missions.length} Cleared`;
      compBadge.classList.toggle('all-done', clearedCount === missions.length);
    }

    listEl.innerHTML = '';
    for (const m of missions) {
      const rec = this.missionProgress[m.id];
      const isSelected = m.id === this.selectedMissionId;
      const isRunning = m.id === this.activeMissionId;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `ms-card${isSelected ? ' selected' : ''}${isRunning ? ' running' : ''}`;
      card.dataset.mission = m.id;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', String(isSelected));

      let rightHtml = `<span class="ms-tag${isRunning ? ' live' : ''}">${isRunning ? 'LIVE' : m.badge}</span>`;
      if (rec && rec.completed) {
        const stars = '★'.repeat(rec.bestStars || 1);
        const col = rec.bestGrade === 'S' ? '#fbbf24' : rec.bestGrade === 'A' ? '#34d399' : '#38bdf8';
        rightHtml = `<span class="ms-mini-grade" style="color:${col};background:${col}22;border:1px solid ${col}55;">${rec.bestGrade} ${stars}</span>${isRunning ? '<span class="ms-tag live">LIVE</span>' : ''}`;
      }

      card.innerHTML = `
        <div class="ms-card-left">
          <span class="ms-card-num" style="color:${m.accent};background:${m.accent}20;border-color:${m.accent}55;">${m.order}</span>
          <div class="ms-card-copy">
            <div class="ms-card-title">${m.title}</div>
            <div class="ms-card-sub">${m.cityLabel}</div>
          </div>
        </div>
        <div class="ms-card-right">${rightHtml}</div>
      `;
      card.addEventListener('click', () => this.selectMission(m.id));
      listEl.appendChild(card);
    }
  }

  _renderMissionDetail() {
    const mission = getMissionById(this.selectedMissionId) || listMissions()[0];
    if (!mission) return;

    const isRunning = this.activeMissionId === mission.id;
    const ev = isRunning ? this.activeMissionEval : null;
    const rec = this.missionProgress[mission.id];

    const titleEl = document.getElementById('ms-active-title');
    const cityEl = document.getElementById('ms-active-city');
    const briefEl = document.getElementById('ms-active-brief');
    if (titleEl) titleEl.textContent = mission.title;
    if (cityEl) {
      const zoneTag = mission.focusZone ? ` · ${mission.focusZone.label}` : '';
      cityEl.textContent = `${mission.cityLabel}${zoneTag}`;
    }
    if (briefEl) briefEl.textContent = mission.brief;

    const gradePill = document.getElementById('ms-grade-pill');
    const gradeLetter = document.getElementById('ms-grade-letter');
    const gradeScore = document.getElementById('ms-grade-score');
    if (gradePill && gradeLetter && gradeScore) {
      if (ev && ev.completed) {
        gradePill.className = 'ms-grade-pill cleared';
        gradeLetter.textContent = `${ev.grade} ${'★'.repeat(ev.stars)}`;
        gradeLetter.style.color = ev.gradeColor;
        gradeScore.textContent = `${ev.score}/100`;
        gradeScore.style.color = '#d1fae5';
      } else if (ev) {
        gradePill.className = 'ms-grade-pill live';
        gradeLetter.textContent = `${ev.passedTargetsCount}/${ev.totalTargetsCount}`;
        gradeLetter.style.color = '#38bdf8';
        gradeScore.textContent = `${ev.score} pts`;
        gradeScore.style.color = '#cbd5e1';
      } else if (rec && rec.completed) {
        gradePill.className = 'ms-grade-pill cleared';
        gradeLetter.textContent = `Best ${rec.bestGrade}`;
        gradeLetter.style.color = '#fbbf24';
        gradeScore.textContent = `${rec.bestScore}/100`;
        gradeScore.style.color = '#d1fae5';
      } else {
        gradePill.className = 'ms-grade-pill idle';
        gradeLetter.textContent = '—';
        gradeLetter.style.color = '#94a3b8';
        gradeScore.textContent = 'Ready';
        gradeScore.style.color = '#94a3b8';
      }
    }

    const objWrap = document.getElementById('ms-objectives');
    if (objWrap) {
      if (ev) {
        objWrap.innerHTML = ev.objectives
          .map((o) => {
            const cls = o.violated ? 'violated' : o.passed ? 'passed' : '';
            const icon = o.violated ? '!' : o.passed ? '✓' : '○';
            const pct = Math.round(clamp(o.progress, 0, 1) * 100);
            return `
              <div class="ms-obj-pill ${cls}">
                <div class="ms-obj-row">
                  <span class="ms-obj-lbl"><span class="ms-obj-icon">${icon}</span><span>${o.label}</span></span>
                  <span class="ms-obj-val">${o.currentText} / ${o.targetText}</span>
                </div>
                <div class="ms-bar-track"><div class="ms-bar-fill" style="width:${pct}%"></div></div>
              </div>
            `;
          })
          .join('');
      } else {
        objWrap.innerHTML = mission.objectives
          .map(
            (o) => `
              <div class="ms-obj-pill">
                <div class="ms-obj-row">
                  <span class="ms-obj-lbl"><span class="ms-obj-icon">○</span><span>${o.label}</span></span>
                  <span class="ms-obj-val">${o.kind === 'constraint' ? 'Constraint' : 'Target'}</span>
                </div>
                <div class="ms-bar-track"><div class="ms-bar-fill" style="width:0%"></div></div>
              </div>
            `
          )
          .join('');
      }
    }

    const launchBtn = document.getElementById('btn-launch-mission');
    if (launchBtn) {
      launchBtn.textContent = isRunning ? '▶ Relaunch Mission' : '▶ Launch Mission';
    }

    this._renderMissionHint();
  }

  _renderMissionHint() {
    const hintBox = document.getElementById('ms-hint-box');
    if (!hintBox) return;
    if (!this.missionHintVisible) {
      hintBox.style.display = 'none';
      return;
    }
    const mission = getMissionById(this.selectedMissionId) || listMissions()[0];
    if (!mission) return;
    const isRunning = this.activeMissionId === mission.id && this.activeMissionEval;
    const text = isRunning ? this.activeMissionEval.hint : mission.hints[0];
    hintBox.style.display = 'block';
    hintBox.textContent = `✦ Engineering Hint: ${text}`;
  }

  /* ==================== HIGH-RES ARCHITECTURAL POSTER & REPORT EXPORTER (M20) ==================== */
  _setPosterOpen(open) {
    this.posterOpen = Boolean(open);
    const backdrop = document.getElementById('poster-modal-backdrop');
    const btnDock = document.getElementById('btn-poster-dock');
    if (backdrop) {
      backdrop.classList.toggle('visible', this.posterOpen);
      backdrop.setAttribute('aria-hidden', String(!this.posterOpen));
    }
    if (btnDock) {
      btnDock.classList.toggle('active', this.posterOpen);
      btnDock.setAttribute('aria-expanded', String(this.posterOpen));
    }

    if (this.posterOpen) {
      if (this.blueprintOpen) this._setBlueprintOpen(false);
      // Sync default poster map layer cleanly with active 3D viewport layer
      const curLayer = this.renderer.options.layer;
      if (curLayer === 'aqi' || curLayer === 'humidity' || curLayer === 'utci') {
        this.posterLayer = curLayer;
      } else {
        this.posterLayer = 'utci';
      }
      this._syncPosterControlsUI();
      this._refreshPosterPreview();
    }
  }

  _syncPosterControlsUI() {
    document.querySelectorAll('#poster-theme-group .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === this.posterTheme);
    });
    document.querySelectorAll('#poster-layer-group .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.posterLayer === this.posterLayer);
    });
    const wrap = document.getElementById('poster-preview-wrap');
    if (wrap) {
      wrap.classList.toggle('print', this.posterTheme === 'print');
      wrap.classList.toggle('dark', this.posterTheme !== 'print');
    }
  }

  _posterOptions() {
    const reuseDiurnal = !this._diurnalDirty && this.diurnalProfile ? this.diurnalProfile : null;
    const reuseBaseSeries = !this._diurnalBaselineDirty && this._baselineDiurnalSeries ? this._baselineDiurnalSeries : null;
    return {
      theme: this.posterTheme,
      layer: this.posterLayer,
      unit: this.unit,
      cityMeta: this.currentCityMeta,
      routeData: this.routeEnabled && this.routeData ? this.routeData : null,
      routeStart: this.routeStart,
      routeEnd: this.routeEnd,
      includeRoute: this.routeEnabled,
      diurnalProfile: reuseDiurnal,
      baselineDiurnalSeries: reuseBaseSeries,
      missionEval: this.activeMissionEval,
    };
  }

  _setPosterStatus(text, tone = '') {
    const el = document.getElementById('poster-status');
    if (!el) return;
    el.textContent = text;
    el.className = tone ? `poster-status ${tone}` : 'poster-status';
  }

  _refreshPosterPreview() {
    const stage = document.getElementById('poster-preview-stage');
    if (!stage) return;
    const opts = this._posterOptions();
    const res = exportClimatePosterSvg(this.solver, this.baselineSolver, opts);
    this._lastPosterSvgResult = res;
    stage.innerHTML = res.svg;

    const badge = document.getElementById('poster-meta-badge');
    if (badge) {
      const env = res.snapshot.environment;
      badge.textContent = `${res.snapshot.cityMeta.shortName} · ${env.dateLabel} ${env.solarHourLabel} · 1600×1000`;
    }
    const kb = (res.svg.length / 1024).toFixed(1);
    const themeLbl = this.posterTheme === 'print' ? 'Light Architectural Print' : 'Dark Obsidian';
    this._setPosterStatus(`Preview ready (${kb} KB SVG · ${themeLbl} · 0 external assets).`, '');
  }

  _downloadPosterSvg() {
    const res = this._lastPosterSvgResult || exportClimatePosterSvg(this.solver, this.baselineSolver, this._posterOptions());
    const filename = `aerothermal-${this._slugCityName()}-${this.posterTheme}-poster.svg`;
    this._downloadTextFile(filename, res.svg, 'image/svg+xml;charset=utf-8');
    const kb = (res.svg.length / 1024).toFixed(1);
    this._setPosterStatus(`Downloaded ${filename} (${kb} KB · 1600×1000 self-contained vector SVG).`, 'ok');
  }

  _downloadPosterPng() {
    // Render one crisp up-to-date 3D frame before compositing the 2x high-res showcase
    this.renderer.render(this.solver, this.baselineSolver);
    const png = exportClimatePosterPng(this.canvas, this.solver, this.baselineSolver, {
      ...this._posterOptions(),
      scale: 2,
    });
    const filename = `aerothermal-${this._slugCityName()}-${this.posterTheme}-2x.png`;
    const triggerUrlDownload = (href, revokeAfter = false) => {
      const a = document.createElement('a');
      a.href = href;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (revokeAfter) setTimeout(() => URL.revokeObjectURL(href), 1500);
    };
    png.toBlob().then((blob) => {
      if (blob) {
        const url = URL.createObjectURL(blob);
        triggerUrlDownload(url, true);
      } else if (png.dataUrl) {
        triggerUrlDownload(png.dataUrl, false);
      }
      this._setPosterStatus(`Downloaded ${filename} (${png.width}×${png.height} 2× high-res PNG showcase).`, 'ok');
    });
  }

  _downloadPosterMarkdown() {
    const md = exportClimateReportMarkdown(this.solver, this.baselineSolver, {
      ...this._posterOptions(),
      includeRoute: true,
    });
    const filename = `aerothermal-${this._slugCityName()}-audit-report.md`;
    this._downloadTextFile(filename, md, 'text/markdown;charset=utf-8');
    const kb = (md.length / 1024).toFixed(1);
    this._setPosterStatus(`Downloaded ${filename} (${kb} KB executive engineering audit report).`, 'ok');
  }

  _copyPosterMarkdown() {
    const md = exportClimateReportMarkdown(this.solver, this.baselineSolver, {
      ...this._posterOptions(),
      includeRoute: true,
    });
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard
        .writeText(md)
        .then(() => {
          this._setPosterStatus(`Copied Markdown engineering audit report (${(md.length / 1024).toFixed(1)} KB) to clipboard.`, 'ok');
        })
        .catch(() => {
          this._downloadPosterMarkdown();
        });
    } else {
      this._downloadPosterMarkdown();
    }
  }

  _loop(nowMs) {
    const dtSec = clamp((nowMs - this._lastFrameMs) / 1000, 0.004, 0.05);
    this._lastFrameMs = nowMs;

    // 24-hour diurnal cycle playback
    if (this.diurnalPlaying) {
      const nextHour = (this.solver.solarHour + dtSec * this.diurnalSpeedHrsPerSec) % 24;
      this.solver.setEnvironment({ solarHour: nextHour });
      this.baselineSolver.setEnvironment({ solarHour: nextHour });
      document.getElementById('solar-slider').value = nextHour.toFixed(2);
      this._updateSolarTelemetryUI();
      if (this.diurnalOpen) {
        this._updateDiurnalHourReadout();
        this._renderDiurnalChart();
      }
    }

    // Advance live D2Q9 fluid + thermal physics
    this.solver.step(2);
    if (this.hasSculpted || this.renderer.options.splitMode || this.diurnalPlaying) {
      this.baselineSolver.step(2);
    }

    // Advance camera inertia & silky glowing wind streamline ribbons
    this.renderer.tick(this.solver, this.baselineSolver, dtSec);
    this.renderer.render(this.solver, this.baselineSolver);

    // Refresh KPI strip, Cool Path routes, Canyon Slice & micro-probe cleanly at ~5 Hz
    this._kpiAccumSec += dtSec;
    if (this._kpiAccumSec >= 0.2) {
      this._kpiAccumSec = 0;
      const curBackend = this.solver.isGpuActive() ? 'webgl2-mrt' : 'cpu';
      if (this._lastEngineBackend !== curBackend) {
        this._lastEngineBackend = curBackend;
        this._updateEngineUI();
      }
      this._updateKPIs();
      if (this.routeEnabled && !this.draggingPin) {
        this._recomputeRoutes();
      }
      if (this.sliceOpen) {
        this._refreshCanyonSlice();
      }
      if (this.isPointerOverCanvas) {
        this._updateMicroProbe();
      }
    }

    requestAnimationFrame((ts) => this._loop(ts));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__aeroThermalApp = new AeroThermalApp();
});
