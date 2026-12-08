/**
 * Sonic Glass — Main Application Controller
 * Orchestrates live 2D FDTD wavefields, hybrid 2.5D/3D acoustic raytracing,
 * live Web Audio binaural convolution, interactive CAD wall tools, and Split A/B Compare.
 */

import { MATERIAL_LIST, getMaterial, getNRC, UNTREATED_FALLBACK } from './materials.js';
import {
  PRESET_ORDER,
  clonePreset,
  resolveWallsForMode,
  WORLD_WIDTH,
  WORLD_HEIGHT,
} from './presets.js';
import { FDTDSolver } from './fdtd.js';
import { createFDTDSolverPair, WEBGL2_DEFAULT_NX, WEBGL2_DEFAULT_NY } from './fdtd-webgl.js';
import { createMultiBandSolverPair } from './fdtd-multiband.js';
import { traceAcousticRays, computeRoomAcoustics, generateRoomIR } from './raytracer.js';
import {
  analyzeRoomEigenmodes,
  computeStandingWaveField,
  buildInteriorAirMask,
} from './eigenmodes.js';
import {
  COVERAGE_METRICS,
  COVERAGE_METRIC_SPECS,
  computeAudienceCoverageScan,
  sampleCoverageAt,
} from './coverage.js';
import {
  TREATMENT_PROFILES,
  getTreatmentProfile,
  captureRoomSnapshot,
  restoreRoomSnapshot,
  stripRoomToUntreated,
  optimizeRoomTreatment,
} from './treatment-optimizer.js';
import {
  computeQRDSequence,
  generateQRDDiffuser,
  generateCurvedArc,
  snapToRoomVertex,
} from './cad-primitives.js';
import {
  MAX_ENSEMBLE_SOURCES,
  ENSEMBLE_INSTRUMENTS,
  getInstrumentSpec,
  clampSourceToRoom,
  createEnsembleSource,
  buildEnsemblePreset,
  findNextSourcePosition,
  getNextFreeSlotIndex,
  injectEnsembleSources,
  traceAndSynthesizeEnsemble,
} from './ensemble.js';
import { BinauralEngine, AUDIO_STEMS } from './binaural.js';
import { AudioEnvelopeFollower } from './audio-input.js';
import {
  exportRoomIrWav,
  exportRoomJson,
  importRoomJson,
  exportRoomSvg,
} from './export-io.js';
import {
  AcousticRenderer,
  renderSchroederChart,
  renderSpectrumChart,
  renderPinnaTransferChart,
  renderWaveformSparkline,
  renderBonelloChart,
} from './renderer.js';
import {
  VIEW_MODES,
  createCamera3D,
  orbitCamera3D,
  zoomCamera3D,
  updatePovCameraFromListener,
} from './view3d.js';
import {
  CHALLENGES,
  CHALLENGE_ORDER,
  getChallengeById,
  launchChallengeSetup,
  evaluateChallenge,
  loadChallengeProgress,
  recordChallengeAttempt,
  resetChallengeProgress,
  summarizeChallengeProgress,
} from './challenges.js';

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function stiRating(sti) {
  if (sti >= 0.75) return 'Excellent';
  if (sti >= 0.6) return 'Good';
  if (sti >= 0.45) return 'Fair';
  if (sti >= 0.3) return 'Poor';
  return 'Bad';
}

export class SonicGlassApp {
  constructor() {
    this.canvas = document.getElementById('acoustic-canvas');
    this.schroederCanvas = document.getElementById('schroeder-canvas');
    this.spectrumCanvas = document.getElementById('spectrum-canvas');
    this.hrtfCanvas = document.getElementById('hrtf-canvas');
    this.sparklineCanvas = document.getElementById('waveform-sparkline');
    this.bonelloCanvas = document.getElementById('bonello-canvas');

    this.renderer = new AcousticRenderer(this.canvas);
    this.binaural = new BinauralEngine();
    this.inputEnvelope = new AudioEnvelopeFollower();
    this._dragDepth = 0;

    // Adaptive WebGL2 GPU (512x320) -> CPU (240x150) FDTD solver pair (Single-Band or Tri-Band RGB)
    this._solverBundle = null;
    this.fdtd = null;
    this.fdtdUntreated = null;
    this.engineMode = 'webgl2';
    this.dispersionMode = 'single'; // 'single' | 'triband'
    this.bandView = 'rgb';          // 'rgb' | 'low' | 'mid' | 'high'
    this.gpuSupported = false;
    this.enginePrecision = 'Float32';
    this.engineFallbackReason = null;
    this._initSolverBackend('webgl2', this.dispersionMode);

    // Application state
    this.presetId = 'cathedral';
    this.room = clonePreset(this.presetId);
    this.wallsUntreated = resolveWallsForMode(this.room.walls, 'untreated');

    // M13: Multi-Source Orchestra & Ensemble state (default crisp Solo on initial load)
    this.ensemblePreset = 'solo'; // 'solo' | 'quartet' | 'chamber' | 'custom'
    this.sources = buildEnsemblePreset('solo', this.room, {
      defaultStem: this.room.defaultStem || 'cello',
      defaultFreq: 380,
      defaultEl: 0,
    });
    this.selectedSourceId = this.sources[0].id;
    this.geometryVersion = 1;
    this._ensembleCache = new Map();
    this._ensembleCacheUntreated = new Map();
    this.ensembleEntries = [];
    this.ensembleEntriesUntreated = [];

    this.tool = 'interact'; // 'interact' | 'pulse' | 'draw' | 'qrd' | 'arc' | 'brush' | 'erase'
    this.selectedMaterial = 'foam';

    // M14: Parametric QRD Diffuser & Curved Arc CAD parameters + Undo history
    this.qrdOrder = 7; // 7 | 11 | 13
    this.qrdFreqHz = 500; // 500..2000 Hz
    this.qrdFlipNormal = false;
    this.arcMode = 'convex'; // 'convex' | 'concave'
    this.arcCurveType = 'circular'; // 'circular' | 'parabolic'
    this.arcBulge = 0.28; // 0.10..0.45
    this.wallUndoStack = [];
    this.snapVertex = null;

    // Visualization layers
    this.showWavefield = true;
    this.showHeatmap = true;
    this.showRays = true;
    this.showModes = false;

    // M15: Room Eigenmode, Schroeder Crossover & Standing-Wave Modal Inspector state
    this.modalAnalysis = null;
    this.selectedModeId = null;
    this.modeFilter = 'all'; // 'all' | 'Axial' | 'Tangential' | 'Oblique'
    this.activeModeField = null;
    this.modeExciting = false;
    this._interiorAirMask = null;
    this._interiorAirMaskVersion = -1;

    // M16: Acoustic Treatment Auto-Optimizer (Target RT60 Solver) state
    this.optProfileId = 'speech';
    this.optTargetRt60 = 0.55;
    this.optSnapshot = null;
    this.optLastResult = null;
    this.optIsBare = false;

    // M17: Room IR WAV & Architectural JSON/SVG Blueprint Export/Import state
    this.exportModalOpen = false;
    this.exportIrFormat = 'pcm24';      // 'pcm24' | 'float32'
    this.exportIrSampleRate = 48000;    // 48000 | 44100
    this.exportIrProfile = 'treated';   // 'treated' | 'untreated'
    this.exportSvgRays = true;
    this.exportSvgTheme = 'blueprint';  // 'blueprint' | 'light'
    this._lastExportSvg = null;

    // M18: 3D Isometric / POV Walkthrough Hybrid Acoustic Ray Visualizer state
    this.viewMode = VIEW_MODES.PLAN_2D; // '2d' | 'iso3d' | 'pov' (default 2D Plan)
    this.camera3D = createCamera3D(this.room, VIEW_MODES.ISO_3D);
    this.showCeiling3D = true;
    this.showPhotons3D = true;
    this._orbitLastPtr = null;
    this._povKeys = new Set();
    this._povAcousticsDirty = false;
    this._povLastAcousticsMs = 0;

    // M19: Spatial Audience Coverage Heatmap (RT60 / C80 / STI / SPL / EDT Grid Scan) — off by default
    this.showCoverage = false;
    this.coverageMetric = COVERAGE_METRICS.C80; // 'c80' | 'sti' | 'spl' | 'edt'
    this.coverageScan = null;
    this.coverageScanUntreated = null;
    this.coverageHover = null;
    this._coverageFineMask = null;
    this._coverageFineMaskUntreated = null;
    this._coverageFineMaskVersion = -1;
    this._coverageVersion = 1;

    // M20: Interactive Guided Acoustics Masterclass & Scored Challenges state
    this.challengeModalOpen = false;
    this.selectedChallengeId = CHALLENGE_ORDER[0];
    this.activeChallengeId = null;
    this.activeChallengeEval = null;
    this.challengeShowLesson = false;
    this.challengeBannerShowHint = false;
    this.challengeProgress = loadChallengeProgress();
    this._challengeCovCacheKey = '';
    this._challengeCovCache = null;

    // Excitation controls
    this.autoPulse = true;
    this.waveType = 'ricker'; // 'ricker' | 'sine' | 'impulse'
    this.toneFreq = 380;
    this.stepsPerFrame = this._computeStepsPerFrame();

    // Split-Screen Untreated vs Treated A/B Compare
    this.splitCompare = false;
    this.splitRatio = 0.5;
    this.activeAudioMode = 'treated'; // 'treated' | 'untreated'

    // M11: KEMAR / MIT 3D Structural HRTF controls
    this.hrtfMode = 'kemar'; // 'kemar' | 'simple'
    this.sourceElevationDeg = 0; // -30° to +60°

    // Raytracer & Acoustic telemetry snapshots
    this.rayResult = null;
    this.acoustics = null;
    this.irData = null;

    this.rayResultUntreated = null;
    this.acousticsUntreated = null;
    this.irDataUntreated = null;

    // Interaction state
    this.dragMode = null; // 'source' | 'listener' | 'listener-rot' | 'split' | 'draw' | 'qrd' | 'arc'
    this.dragSourceId = null;
    this.drawDraft = null;
    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this.hoverTarget = null;
    this.hoverSourceId = null;
    this.customWallCounter = 1;

    // Animation timing & live SPL telemetry
    this.animTime = 0;
    this.lastFrameTime = performance.now();
    this.pulseTimer = 0;
    this.smoothedSpl = 72.0;
    this.hudTick = 0;

    this._isNarrowViewport = window.innerWidth < 768;
    this._buildUI();
    this._applyResponsiveDrawers(true);
    this._bindCanvasEvents();
    this._resizeStage();
    window.addEventListener('resize', () => {
      const nowNarrow = window.innerWidth < 768;
      if (nowNarrow !== this._isNarrowViewport) {
        this._isNarrowViewport = nowNarrow;
        this._applyResponsiveDrawers(true);
      }
      this._resizeStage();
      this._renderCharts();
    });

    // Load default preset LIVE with pre-warmed luminous wavefield on frame 0!
    this.loadPreset('cathedral', true);
    this._syncEngineUI();
    this._syncDispersionUI();
    this._syncChallengesDockBadge();
    this._startLoop();
  }

  _computeStepsPerFrame() {
    const isGPU = this.engineMode === 'webgl2';
    if (this.dispersionMode === 'triband') {
      return isGPU ? 4 : 2;
    }
    return isGPU ? 6 : 3;
  }

  _initSolverBackend(preferredMode = 'webgl2', dispersionMode = this.dispersionMode) {
    if (this._solverBundle && this._solverBundle.dispose) {
      this._solverBundle.dispose();
    }

    const factory = dispersionMode === 'triband' ? createMultiBandSolverPair : createFDTDSolverPair;
    const bundle = factory({
      preferredMode,
      gpuNx: WEBGL2_DEFAULT_NX,
      gpuNy: WEBGL2_DEFAULT_NY,
      cpuNx: 240,
      cpuNy: 150,
      worldWidth: WORLD_WIDTH,
      worldHeight: WORLD_HEIGHT,
    });

    this._solverBundle = bundle;
    this.fdtd = bundle.primary;
    this.fdtdUntreated = bundle.untreated;
    this.engineMode = bundle.mode;
    this.gpuSupported = bundle.gpuSupported;
    this.enginePrecision = bundle.precision;
    this.engineFallbackReason = bundle.fallbackReason;
    this.stepsPerFrame = this._computeStepsPerFrame();

    // Automatic runtime CPU fallback if the browser ever loses the WebGL2 context
    if (bundle.sharedGL && bundle.sharedGL.canvas) {
      bundle.sharedGL.canvas.addEventListener(
        'webglcontextlost',
        (evt) => {
          evt.preventDefault();
          if (bundle.sharedGL) bundle.sharedGL.contextLost = true;
          this.gpuSupported = false;
          this.engineFallbackReason = 'webgl-context-lost';
          this.setEngineMode('cpu');
        },
        { once: true }
      );
    }
  }

  setEngineMode(targetMode) {
    const desired = targetMode === 'webgl2' ? 'webgl2' : 'cpu';
    if (desired === 'webgl2' && !this.gpuSupported && this.engineMode === 'cpu') {
      this._syncEngineUI();
      return;
    }
    if (desired === this.engineMode && this.fdtd) {
      this._syncEngineUI();
      return;
    }

    this._initSolverBackend(desired, this.dispersionMode);
    this._syncGeometryToFDTD(true);
    this._prewarmField();
    this._syncEngineUI();
    this._syncDispersionUI();
  }

  setDispersionMode(mode) {
    const desired = mode === 'triband' ? 'triband' : 'single';
    if (desired === this.dispersionMode && this.fdtd) {
      this._syncDispersionUI();
      return;
    }

    this.dispersionMode = desired;
    if (desired === 'single') {
      this.bandView = 'rgb';
    }
    this._initSolverBackend(this.engineMode, this.dispersionMode);
    this._syncGeometryToFDTD(true);
    this._prewarmField();
    this._syncEngineUI();
    this._syncDispersionUI();
  }

  setBandView(view) {
    const valid = ['rgb', 'low', 'mid', 'high'].includes(view) ? view : 'rgb';
    this.bandView = valid;
    if (this.dispersionMode !== 'triband') {
      this.setDispersionMode('triband');
      return;
    }
    this._syncDispersionUI();
  }

  _syncDispersionUI() {
    const isTri = this.dispersionMode === 'triband';
    const singleBtn = document.getElementById('disp-mode-single');
    const triBtn = document.getElementById('disp-mode-triband');
    const inspectRow = document.getElementById('band-inspect-row');
    const legend = document.getElementById('dispersion-legend');
    const freqVal = document.getElementById('freq-val');

    if (singleBtn) singleBtn.classList.toggle('active', !isTri);
    if (triBtn) triBtn.classList.toggle('active-rgb', isTri);
    if (inspectRow) inspectRow.style.display = isTri ? 'flex' : 'none';
    if (legend) legend.classList.toggle('is-active', isTri);

    document.querySelectorAll('[data-bandview]').forEach((btn) => {
      const v = btn.dataset.bandview;
      const isSelected = isTri && v === this.bandView;
      btn.classList.toggle('active-rgb', isSelected && v === 'rgb');
      btn.classList.toggle('active-low', isSelected && v === 'low');
      btn.classList.toggle('active-mid', isSelected && v === 'mid');
      btn.classList.toggle('active-high', isSelected && v === 'high');
    });

    if (freqVal) {
      freqVal.textContent = isTri ? '125·1k·4k Hz' : `${this.toneFreq} Hz`;
    }
  }

  _syncEngineUI() {
    const isGPU = this.engineMode === 'webgl2' && Boolean(this.fdtd && this.fdtd.isGPU);
    const isTri = this.dispersionMode === 'triband';
    const labelText = isGPU
      ? `GPU ${this.fdtd.nx}×${this.fdtd.ny}`
      : `CPU ${this.fdtd.nx}×${this.fdtd.ny}`;

    const topBtn = document.getElementById('btn-engine-top');
    if (topBtn) {
      topBtn.classList.toggle('active-gpu', isGPU);
      topBtn.classList.toggle('active-cpu', !isGPU);
      const lbl = topBtn.querySelector('.engine-top-label');
      if (lbl) lbl.textContent = labelText;
      topBtn.title = isGPU
        ? `WebGL2 ${this.enginePrecision} FBO FDTD (${this.fdtd.nx}×${this.fdtd.ny}${isTri ? ' · 3-Band' : ''}) — click to switch to CPU 240×150`
        : this.gpuSupported
          ? `CPU Float32 FDTD (240×150${isTri ? ' · 3-Band' : ''}) — click to switch to WebGL2 GPU 512×320`
          : `CPU Float32 FDTD fallback (WebGL2 float FBO unavailable: ${this.engineFallbackReason || 'unsupported'})`;
    }

    const gpuChip = document.getElementById('engine-mode-gpu');
    const cpuChip = document.getElementById('engine-mode-cpu');
    const badge = document.getElementById('engine-badge');
    if (gpuChip) {
      gpuChip.classList.toggle('active', isGPU);
      gpuChip.disabled = !this.gpuSupported && !isGPU;
      gpuChip.title = this.gpuSupported || isGPU
        ? `WebGL2 GPU float FBO solver (${WEBGL2_DEFAULT_NX}×${WEBGL2_DEFAULT_NY})`
        : `WebGL2 float FBO unsupported (${this.engineFallbackReason || 'fallback active'})`;
    }
    if (cpuChip) {
      cpuChip.classList.toggle('active-amber', !isGPU);
      cpuChip.classList.toggle('active', false);
    }
    if (badge) {
      const base = isGPU
        ? `WebGL2 ${this.enginePrecision}`
        : this.gpuSupported
          ? 'CPU Float32'
          : 'CPU Fallback';
      badge.textContent = isTri ? `${base} · 3B` : base;
      badge.classList.toggle('is-gpu', isGPU);
    }
  }

  _resizeStage() {
    const rightHud = document.getElementById('right-hud');
    const leftDock = document.getElementById('left-dock');
    const hudCollapsed = Boolean(rightHud && rightHud.classList.contains('collapsed'));
    const leftCollapsed = Boolean(leftDock && leftDock.classList.contains('collapsed'));
    this.renderer.resize(hudCollapsed, leftCollapsed);
  }

  _applyResponsiveDrawers(autoCollapseNarrow = false) {
    const rightHud = document.getElementById('right-hud');
    const leftDock = document.getElementById('left-dock');
    const hudBtn = document.getElementById('btn-collapse-hud');
    const leftBtn = document.getElementById('btn-collapse-left');
    if (!rightHud || !leftDock) return;

    if (window.innerWidth < 768 && autoCollapseNarrow) {
      rightHud.classList.add('collapsed');
      leftDock.classList.add('collapsed');
      if (hudBtn) hudBtn.textContent = 'HUD';
      if (leftBtn) leftBtn.textContent = 'Tools';
    } else if (window.innerWidth >= 768) {
      leftDock.classList.remove('collapsed');
      rightHud.classList.remove('collapsed');
      if (hudBtn) hudBtn.textContent = 'Hide';
      if (leftBtn) leftBtn.textContent = 'Hide';
    }
  }

  _buildUI() {
    // 1. Preset selector pills
    const presetStrip = document.getElementById('preset-strip');
    const allPresets = {};
    for (const id of PRESET_ORDER) {
      allPresets[id] = clonePreset(id);
    }

    presetStrip.innerHTML = '';
    for (const id of PRESET_ORDER) {
      const p = allPresets[id];
      const btn = document.createElement('button');
      btn.className = 'preset-btn';
      btn.dataset.preset = id;
      btn.textContent = p.shortName;
      btn.title = `${p.name} — ${p.subtitle}`;
      btn.addEventListener('click', () => this.loadPreset(id, true));
      presetStrip.appendChild(btn);
    }

    // 2. Material palette
    const matList = document.getElementById('material-list');
    matList.innerHTML = '';
    for (const mat of MATERIAL_LIST) {
      const btn = document.createElement('button');
      btn.className = 'mat-btn' + (mat.id === this.selectedMaterial ? ' active' : '');
      btn.dataset.mat = mat.id;
      btn.title = `${mat.name} (${mat.category}): ${mat.description}`;
      btn.innerHTML = `
        <span class="mat-left">
          <span class="mat-swatch" style="background:${mat.color}; box-shadow: 0 0 8px ${mat.glow};"></span>
          <span>${mat.shortName}</span>
        </span>
        <span class="mat-nrc">NRC ${getNRC(mat).toFixed(2)}</span>
      `;
      btn.addEventListener('click', () => {
        this.selectedMaterial = mat.id;
        matList.querySelectorAll('.mat-btn').forEach((el) => el.classList.toggle('active', el.dataset.mat === mat.id));
        if (this.tool === 'interact' || this.tool === 'pulse' || this.tool === 'erase') {
          this.setTool('draw');
        }
      });
      matList.appendChild(btn);
    }

    // 3. CAD Tool buttons & M14 Parametric Primitive Controls
    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => this.setTool(btn.dataset.tool));
    });

    const undoBtn = document.getElementById('btn-cad-undo');
    if (undoBtn) {
      undoBtn.addEventListener('click', () => this.undoLastWallEdit());
    }

    document.querySelectorAll('[data-qrd-n]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = Number(btn.dataset.qrdN);
        if ([7, 11, 13].includes(n)) {
          this.qrdOrder = n;
          if (this.drawDraft && this.drawDraft.kind === 'qrd') {
            this.drawDraft.qrdOrder = n;
          }
          this._syncCadPrimitivesUI();
        }
      });
    });

    const qrdFreqSlider = document.getElementById('qrd-freq-slider');
    if (qrdFreqSlider) {
      qrdFreqSlider.addEventListener('input', () => {
        this.qrdFreqHz = Math.max(500, Math.min(2000, Number(qrdFreqSlider.value) || 500));
        if (this.drawDraft && this.drawDraft.kind === 'qrd') {
          this.drawDraft.qrdFreqHz = this.qrdFreqHz;
        }
        this._syncCadPrimitivesUI();
      });
    }

    const qrdFlipBtn = document.getElementById('btn-qrd-flip');
    if (qrdFlipBtn) {
      qrdFlipBtn.addEventListener('click', () => {
        this.qrdFlipNormal = !this.qrdFlipNormal;
        if (this.drawDraft && this.drawDraft.kind === 'qrd') {
          this.drawDraft.flipNormal = this.qrdFlipNormal;
        }
        this._syncCadPrimitivesUI();
      });
    }

    document.querySelectorAll('[data-arc-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.arcMode = btn.dataset.arcMode === 'concave' ? 'concave' : 'convex';
        if (this.drawDraft && this.drawDraft.kind === 'arc') {
          this.drawDraft.arcMode = this.arcMode;
        }
        this._syncCadPrimitivesUI();
      });
    });

    document.querySelectorAll('[data-arc-curve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.arcCurveType = btn.dataset.arcCurve === 'parabolic' ? 'parabolic' : 'circular';
        if (this.drawDraft && this.drawDraft.kind === 'arc') {
          this.drawDraft.curveType = this.arcCurveType;
        }
        this._syncCadPrimitivesUI();
      });
    });

    const arcBulgeSlider = document.getElementById('arc-bulge-slider');
    if (arcBulgeSlider) {
      arcBulgeSlider.addEventListener('input', () => {
        const pct = Math.max(10, Math.min(45, Number(arcBulgeSlider.value) || 28));
        this.arcBulge = pct / 100;
        if (this.drawDraft && this.drawDraft.kind === 'arc') {
          this.drawDraft.bulge = this.arcBulge;
        }
        this._syncCadPrimitivesUI();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.challengeModalOpen) {
        e.preventDefault();
        this.closeChallengesModal();
        return;
      }
      if (e.key === 'Escape' && this.exportModalOpen) {
        e.preventDefault();
        this.closeExportModal();
        return;
      }
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (this.wallUndoStack.length > 0) {
          e.preventDefault();
          this.undoLastWallEdit();
        }
      } else if (e.key.toLowerCase() === 'f') {
        if (this.tool === 'qrd') {
          this.qrdFlipNormal = !this.qrdFlipNormal;
          if (this.drawDraft && this.drawDraft.kind === 'qrd') {
            this.drawDraft.flipNormal = this.qrdFlipNormal;
          }
          this._syncCadPrimitivesUI();
        } else if (this.tool === 'arc') {
          this.arcMode = this.arcMode === 'concave' ? 'convex' : 'concave';
          if (this.drawDraft && this.drawDraft.kind === 'arc') {
            this.drawDraft.arcMode = this.arcMode;
          }
          this._syncCadPrimitivesUI();
        }
      } else if (e.key.toLowerCase() === 'r' && (this.viewMode === VIEW_MODES.ISO_3D || this.viewMode === VIEW_MODES.POV_WALK)) {
        e.preventDefault();
        this.resetCamera3D();
      } else if (this.viewMode === VIEW_MODES.POV_WALK) {
        const k = e.key.toLowerCase();
        if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
          e.preventDefault();
          this._povKeys.add(k);
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (this._povKeys.has(k)) {
        this._povKeys.delete(k);
      }
    });

    window.addEventListener('blur', () => {
      this._povKeys.clear();
    });

    this._syncCadPrimitivesUI();

    // 4. Topbar Split A/B, Audio Toggle, Audition Clap
    const splitBtn = document.getElementById('btn-split');
    splitBtn.addEventListener('click', () => {
      this.setSplitCompare(!this.splitCompare);
    });

    const audioBtn = document.getElementById('btn-audio');
    audioBtn.addEventListener('click', async () => {
      if (this.binaural.isPlaying) {
        this.binaural.stop();
        this._syncAudioUI(false);
        this._syncAudioInputUI();
        return;
      }
      const playing = await this.binaural.play();
      this._syncAudioUI(playing);
      this._syncAudioInputUI();
      if (playing) {
        this._syncBinauralIR();
      }
    });

    const clapBtn = document.getElementById('btn-clap');
    clapBtn.addEventListener('click', async () => {
      this._emitEnsembleWave(3.0, 'ricker');
      this._syncBinauralIR();
      await this.binaural.triggerClap();
    });

    // 4b. M13 Ensemble & Sources Controls
    document.querySelectorAll('[data-ensemble]').forEach((btn) => {
      btn.addEventListener('click', () => this.setEnsemblePreset(btn.dataset.ensemble));
    });
    const addSourceBtn = document.getElementById('btn-add-source');
    if (addSourceBtn) {
      addSourceBtn.addEventListener('click', () => this.addEnsembleSource());
    }

    const bindSourceSlider = (id, handler) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', () => handler(Number(el.value)));
    };
    bindSourceSlider('src-gain-slider', (pct) => {
      const sel = this.getSelectedSource();
      if (!sel) return;
      sel.gain = Math.max(0, Math.min(1.5, pct / 100));
      this._syncBinauralIR();
      this._syncEnsembleInspector();
      if (this.waveType === 'sine') this._retriggerSineSources();
      this._evaluateActiveChallenge();
    });
    bindSourceSlider('src-phase-slider', (deg) => {
      const sel = this.getSelectedSource();
      if (!sel) return;
      sel.phaseDeg = ((Math.round(deg) % 360) + 360) % 360;
      this._syncEnsembleInspector();
      if (this.waveType === 'sine') {
        this._retriggerSineSources();
      } else {
        this._emitEnsembleWave(2.7, this.waveType);
      }
    });
    bindSourceSlider('src-delay-slider', (ms) => {
      const sel = this.getSelectedSource();
      if (!sel) return;
      sel.delayMs = Math.max(0, Math.min(40, ms));
      this._syncBinauralIR();
      this._syncEnsembleInspector();
      if (this.waveType !== 'sine') {
        this._emitEnsembleWave(2.7, this.waveType);
      }
    });
    bindSourceSlider('src-freq-slider', (hz) => {
      const sel = this.getSelectedSource();
      if (!sel) return;
      sel.frequency = Math.max(160, Math.min(620, Math.round(hz)));
      if (this.sources.length === 1) {
        this.toneFreq = sel.frequency;
        const gSlider = document.getElementById('freq-slider');
        const gVal = document.getElementById('freq-val');
        if (gSlider) gSlider.value = String(this.toneFreq);
        if (gVal) gVal.textContent = this.dispersionMode === 'triband' ? '125·1k·4k Hz' : `${this.toneFreq} Hz`;
      }
      this._syncEnsembleInspector();
      if (this.waveType === 'sine') {
        this._retriggerSineSources();
      }
    });

    // 5. Audio stem selector, Custom WAV/Audio drop & picker, Live Mic, and mix controls
    const stemSelect = document.getElementById('stem-select');
    stemSelect.innerHTML = '';
    for (const st of AUDIO_STEMS) {
      const opt = document.createElement('option');
      opt.value = st.id;
      opt.textContent = `${st.name} — ${st.desc}`;
      stemSelect.appendChild(opt);
    }
    stemSelect.addEventListener('change', () => {
      const sel = this.getSelectedSource();
      if (sel) {
        const inst = getInstrumentSpec(stemSelect.value);
        sel.stemId = inst.id;
        sel.label = inst.shortName;
      }
      this.binaural.setStem(stemSelect.value);
      this._setAudioInputStatus('', true);
      this._syncBinauralIR();
      this._syncEnsembleUI();
      this._syncAudioUI(this.binaural.isPlaying);
      this._syncAudioInputUI();
    });

    const fileInput = document.getElementById('audio-file-input');
    const loadAudioBtn = document.getElementById('btn-load-audio');
    const clearCustomBtn = document.getElementById('btn-clear-custom');
    const liveMicBtn = document.getElementById('btn-live-mic');
    const micMuteBtn = document.getElementById('btn-mic-mute');

    if (loadAudioBtn && fileInput) {
      loadAudioBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (file) {
          await this.loadCustomAudioFile(file);
        }
      });
    }

    if (clearCustomBtn) {
      clearCustomBtn.addEventListener('click', () => {
        this.binaural.clearCustomTrack();
        this._setAudioInputStatus('', true);
        this._syncAudioUI(this.binaural.isPlaying);
        this._syncAudioInputUI();
      });
    }

    if (liveMicBtn) {
      liveMicBtn.addEventListener('click', async () => {
        await this.toggleLiveMic();
      });
    }

    if (micMuteBtn) {
      micMuteBtn.addEventListener('click', () => {
        this.binaural.setMicMonitorMuted(!this.binaural.micMonitorMuted);
        this._syncAudioInputUI();
      });
    }

    this._bindAudioDropEvents();

    const wetSlider = document.getElementById('wet-slider');
    const wetVal = document.getElementById('wet-val');
    wetSlider.addEventListener('input', () => {
      const pct = Number(wetSlider.value);
      wetVal.textContent = `${pct}%`;
      this.binaural.setWetMix(pct / 100);
    });

    // M11: KEMAR 3D Pinna vs Simple ITD/ILD HRTF mode & Source Elevation (-30°..+60°)
    document.querySelectorAll('[data-hrtfmode]').forEach((btn) => {
      btn.addEventListener('click', () => this.setHrtfMode(btn.dataset.hrtfmode));
    });
    const elevSlider = document.getElementById('elev-slider');
    if (elevSlider) {
      elevSlider.addEventListener('input', () => {
        this.setSourceElevation(Number(elevSlider.value));
      });
    }

    // A/B Audio Room Audition chips
    const audioModeTreated = document.getElementById('audio-mode-treated');
    const audioModeUntreated = document.getElementById('audio-mode-untreated');
    const setAudioMode = (mode) => {
      this.activeAudioMode = mode;
      audioModeTreated.classList.toggle('active-teal', mode === 'treated');
      audioModeUntreated.classList.toggle('active-orange', mode === 'untreated');
      this._syncBinauralIR();
    };
    audioModeTreated.addEventListener('click', () => setAudioMode('treated'));
    audioModeUntreated.addEventListener('click', () => setAudioMode('untreated'));

    // 6. Layer & Wavefield controls
    const topEngineBtn = document.getElementById('btn-engine-top');
    if (topEngineBtn) {
      topEngineBtn.addEventListener('click', () => {
        if (this.engineMode === 'webgl2') {
          this.setEngineMode('cpu');
        } else if (this.gpuSupported) {
          this.setEngineMode('webgl2');
        }
      });
    }

    const gpuChip = document.getElementById('engine-mode-gpu');
    const cpuChip = document.getElementById('engine-mode-cpu');
    if (gpuChip) {
      gpuChip.addEventListener('click', () => this.setEngineMode('webgl2'));
    }
    if (cpuChip) {
      cpuChip.addEventListener('click', () => this.setEngineMode('cpu'));
    }

    // Multi-Band Spectral Dispersion mode & per-band inspector buttons
    document.querySelectorAll('[data-dispmode]').forEach((btn) => {
      btn.addEventListener('click', () => this.setDispersionMode(btn.dataset.dispmode));
    });
    document.querySelectorAll('[data-bandview]').forEach((btn) => {
      btn.addEventListener('click', () => this.setBandView(btn.dataset.bandview));
    });

    const bindToggle = (id, prop) => {
      const el = document.getElementById(id);
      el.classList.toggle('active', this[prop]);
      el.addEventListener('click', () => {
        this[prop] = !this[prop];
        el.classList.toggle('active', this[prop]);
      });
    };
    bindToggle('toggle-wave', 'showWavefield');
    bindToggle('toggle-heat', 'showHeatmap');
    bindToggle('toggle-rays', 'showRays');
    bindToggle('toggle-autopulse', 'autoPulse');

    // M15: Standing-Wave Modal Overlay toggle, type filter chips & 1-click Excite Mode
    const modesToggleBtn = document.getElementById('toggle-modes');
    if (modesToggleBtn) {
      modesToggleBtn.addEventListener('click', () => this.setShowModes(!this.showModes));
    }

    // M19: Spatial Audience Coverage Heatmap toggle & metric selector (C80 | STI | SPL | EDT)
    const covToggleBtn = document.getElementById('toggle-coverage');
    if (covToggleBtn) {
      covToggleBtn.addEventListener('click', () => this.setShowCoverage(!this.showCoverage));
    }
    document.querySelectorAll('[data-covmetric]').forEach((btn) => {
      btn.addEventListener('click', () => this.setCoverageMetric(btn.dataset.covmetric, true));
    });
    document.querySelectorAll('[data-modefilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.modeFilter = btn.dataset.modefilter || 'all';
        this._syncModesUI();
      });
    });
    const exciteModeBtn = document.getElementById('btn-excite-mode');
    if (exciteModeBtn) {
      exciteModeBtn.addEventListener('click', () => this.exciteEigenmode(this.selectedModeId));
    }
    const hideModeBtn = document.getElementById('btn-hide-mode');
    if (hideModeBtn) {
      hideModeBtn.addEventListener('click', () => this.setShowModes(false));
    }

    // M16: Acoustic Treatment Auto-Optimizer (Target RT60 Solver) controls
    document.querySelectorAll('[data-optprofile]').forEach((btn) => {
      btn.addEventListener('click', () => this.setOptimizerProfile(btn.dataset.optprofile));
    });
    const optSlider = document.getElementById('opt-target-slider');
    if (optSlider) {
      optSlider.addEventListener('input', () => {
        this.setOptimizerTargetRt60(Number(optSlider.value));
      });
    }
    const optSolveBtn = document.getElementById('btn-opt-solve');
    if (optSolveBtn) {
      optSolveBtn.addEventListener('click', () => this.solveAcousticTreatment());
    }
    const optRevertBtn = document.getElementById('btn-opt-revert');
    if (optRevertBtn) {
      optRevertBtn.addEventListener('click', () => this.revertAcousticTreatment());
    }

    // Wave excitation type buttons
    document.querySelectorAll('[data-wavetype]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.waveType = btn.dataset.wavetype;
        if (this.waveType !== 'sine') {
          this.modeExciting = false;
        }
        document.querySelectorAll('[data-wavetype]').forEach((b) =>
          b.classList.toggle('active', b.dataset.wavetype === this.waveType)
        );
        this.fdtd.sources = [];
        this.fdtdUntreated.sources = [];
        this._emitEnsembleWave(this.waveType === 'sine' ? 2.2 : 2.7, this.waveType);
      });
    });

    const freqSlider = document.getElementById('freq-slider');
    const freqVal = document.getElementById('freq-val');
    freqSlider.addEventListener('input', () => {
      this.toneFreq = Number(freqSlider.value);
      this.modeExciting = false;
      if (this.sources.length === 1 && this.sources[0]) {
        this.sources[0].frequency = this.toneFreq;
      }
      freqVal.textContent = this.dispersionMode === 'triband' ? '125·1k·4k Hz' : `${this.toneFreq} Hz`;
      if (this.waveType === 'sine') {
        this._retriggerSineSources();
      }
    });

    document.getElementById('btn-clear-waves').addEventListener('click', () => {
      this.fdtd.resetFields();
      this.fdtdUntreated.resetFields();
      this._emitEnsembleWave(2.8, this.waveType);
    });

    document.getElementById('btn-reset-preset').addEventListener('click', () => {
      this.loadPreset(this.presetId, true);
    });

    // Right HUD & Left CAD Dock collapse toggles
    const rightHud = document.getElementById('right-hud');
    const leftDock = document.getElementById('left-dock');
    const collapseHudBtn = document.getElementById('btn-collapse-hud');
    const collapseLeftBtn = document.getElementById('btn-collapse-left');

    if (collapseHudBtn && rightHud) {
      collapseHudBtn.addEventListener('click', () => {
        const collapsed = rightHud.classList.toggle('collapsed');
        const narrow = window.innerWidth < 768;
        collapseHudBtn.textContent = collapsed ? (narrow ? 'HUD' : 'Expand HUD') : 'Hide';
        if (!collapsed && narrow && leftDock) {
          leftDock.classList.add('collapsed');
          if (collapseLeftBtn) collapseLeftBtn.textContent = 'Tools';
        }
        this._resizeStage();
        if (!collapsed) this._renderCharts();
      });
    }

    if (collapseLeftBtn && leftDock) {
      collapseLeftBtn.addEventListener('click', () => {
        const collapsed = leftDock.classList.toggle('collapsed');
        const narrow = window.innerWidth < 768;
        collapseLeftBtn.textContent = collapsed ? 'Tools' : 'Hide';
        if (!collapsed && narrow && rightHud) {
          rightHud.classList.add('collapsed');
          if (collapseHudBtn) collapseHudBtn.textContent = 'HUD';
        }
        this._resizeStage();
      });
    }

    // M17: Room IR WAV & Architectural JSON/SVG Blueprint Export/Import Modal
    this._bindExportModalUI();

    // M20: Interactive Guided Acoustics Masterclass & Scored Challenges Modal/Banner
    this._bindChallengesUI();

    // M18: 3D Isometric / POV Walkthrough Hybrid View Mode Switcher & 3D Camera Controls
    document.querySelectorAll('[data-viewmode]').forEach((btn) => {
      btn.addEventListener('click', () => this.setViewMode(btn.dataset.viewmode));
    });
    const ceil3dBtn = document.getElementById('toggle-3d-ceiling');
    if (ceil3dBtn) {
      ceil3dBtn.addEventListener('click', () => {
        this.showCeiling3D = !this.showCeiling3D;
        this._syncViewModeUI();
      });
    }
    const photons3dBtn = document.getElementById('toggle-3d-photons');
    if (photons3dBtn) {
      photons3dBtn.addEventListener('click', () => {
        this.showPhotons3D = !this.showPhotons3D;
        this._syncViewModeUI();
      });
    }
    const reset3dBtn = document.getElementById('btn-3d-reset');
    if (reset3dBtn) {
      reset3dBtn.addEventListener('click', () => this.resetCamera3D());
    }
    this._syncViewModeUI();
  }

  /* ── M18: 3D Isometric & 1st-Person Listener Walkthrough POV Controls ──── */

  setViewMode(mode) {
    const valid =
      mode === VIEW_MODES.ISO_3D || mode === VIEW_MODES.POV_WALK
        ? mode
        : VIEW_MODES.PLAN_2D;
    this.viewMode = valid;
    this.drawDraft = null;
    this.dragMode = null;
    this._orbitLastPtr = null;
    this._povKeys.clear();

    if (valid === VIEW_MODES.ISO_3D) {
      if (!this.camera3D) {
        this.camera3D = createCamera3D(this.room, VIEW_MODES.ISO_3D);
      } else {
        this.camera3D.mode = VIEW_MODES.ISO_3D;
        this.camera3D.fovDeg = 42;
      }
      this.canvas.style.cursor = 'grab';
    } else if (valid === VIEW_MODES.POV_WALK) {
      if (!this.camera3D) {
        this.camera3D = createCamera3D(this.room, VIEW_MODES.POV_WALK);
      }
      updatePovCameraFromListener(this.camera3D, this.room);
      this.canvas.style.cursor = 'grab';
    } else {
      this.setTool(this.tool);
    }

    this._syncViewModeUI();
    this._updateBottomCaption();
  }

  resetCamera3D() {
    if (!this.room) return;
    if (this.viewMode === VIEW_MODES.POV_WALK) {
      this.camera3D.povPitch = 0.05;
      this.camera3D.povFovDeg = 68;
      updatePovCameraFromListener(this.camera3D, this.room);
    } else {
      this.camera3D = createCamera3D(this.room, VIEW_MODES.ISO_3D);
    }
  }

  _syncViewModeUI() {
    const is3D = this.viewMode === VIEW_MODES.ISO_3D || this.viewMode === VIEW_MODES.POV_WALK;
    document.querySelectorAll('[data-viewmode]').forEach((btn) => {
      const m = btn.dataset.viewmode;
      const active = m === this.viewMode;
      btn.classList.toggle('active', active && m !== VIEW_MODES.POV_WALK);
      btn.classList.toggle('active-amber', active && m === VIEW_MODES.POV_WALK);
    });

    const controls3d = document.getElementById('view3d-controls');
    if (controls3d) {
      controls3d.style.display = is3D ? 'flex' : 'none';
    }
    const ceilBtn = document.getElementById('toggle-3d-ceiling');
    if (ceilBtn) ceilBtn.classList.toggle('active', this.showCeiling3D);
    const photBtn = document.getElementById('toggle-3d-photons');
    if (photBtn) photBtn.classList.toggle('active', this.showPhotons3D);
  }

  _updateBottomCaption() {
    const cap = document.getElementById('bottom-caption');
    if (!cap || !this.room) return;
    if (this.viewMode === VIEW_MODES.ISO_3D) {
      cap.innerHTML = `<strong>${this.room.name} · 3D Iso</strong><span class="caption-sep">|</span><span>Drag to orbit azimuth/elevation · Scroll to zoom · Double-click or R to reset</span>`;
    } else if (this.viewMode === VIEW_MODES.POV_WALK) {
      cap.innerHTML = `<strong>${this.room.name} · POV Walk</strong><span class="caption-sep">|</span><span>Drag to turn Listener head &amp; look up/down · WASD / Arrows to walk</span>`;
    } else {
      cap.innerHTML = `<strong>${this.room.name}</strong><span class="caption-sep">|</span><span>${this.room.subtitle}</span>`;
    }
  }

  /* ── M17: Room IR WAV & Architectural JSON/SVG Blueprint Export/Import ── */

  _bindExportModalUI() {
    const openBtn = document.getElementById('btn-open-export');
    const closeBtn = document.getElementById('btn-close-export');
    const backdrop = document.getElementById('export-modal-backdrop');
    if (openBtn) openBtn.addEventListener('click', () => this.openExportModal());
    if (closeBtn) closeBtn.addEventListener('click', () => this.closeExportModal());
    if (backdrop) backdrop.addEventListener('click', () => this.closeExportModal());

    document.querySelectorAll('[data-irformat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.exportIrFormat = btn.dataset.irformat === 'float32' ? 'float32' : 'pcm24';
        this._syncExportModalUI(false);
      });
    });

    document.querySelectorAll('[data-irrate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = Number(btn.dataset.irrate);
        this.exportIrSampleRate = r === 44100 ? 44100 : 48000;
        this._syncExportModalUI(false);
      });
    });

    document.querySelectorAll('[data-irprofile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.exportIrProfile = btn.dataset.irprofile === 'untreated' ? 'untreated' : 'treated';
        this._syncExportModalUI(false);
      });
    });

    const wavBtn = document.getElementById('btn-export-wav');
    if (wavBtn) wavBtn.addEventListener('click', () => this.downloadRoomIrWav());

    const svgRaysBtn = document.getElementById('btn-svg-rays');
    if (svgRaysBtn) {
      svgRaysBtn.addEventListener('click', () => {
        this.exportSvgRays = !this.exportSvgRays;
        this._syncExportModalUI(false);
      });
    }

    document.querySelectorAll('[data-svgtheme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.exportSvgTheme = btn.dataset.svgtheme === 'light' ? 'light' : 'blueprint';
        this._syncExportModalUI(false);
      });
    });

    const svgBtn = document.getElementById('btn-export-svg');
    if (svgBtn) svgBtn.addEventListener('click', () => this.downloadRoomSvg());

    const copySvgBtn = document.getElementById('btn-copy-svg');
    if (copySvgBtn) {
      copySvgBtn.addEventListener('click', async () => {
        const res = this._buildCurrentSvgExport();
        await this._copyTextToClipboard(res.svg, `Copied SVG blueprint (${(res.byteLength / 1024).toFixed(1)} KB)`);
      });
    }

    const jsonDownBtn = document.getElementById('btn-export-json');
    if (jsonDownBtn) jsonDownBtn.addEventListener('click', () => this.downloadRoomJson());

    const copyJsonBtn = document.getElementById('btn-copy-json');
    if (copyJsonBtn) {
      copyJsonBtn.addEventListener('click', async () => {
        const res = exportRoomJson(this._collectExportState());
        const ta = document.getElementById('export-json-textarea');
        if (ta) ta.value = res.json;
        await this._copyTextToClipboard(res.json, `Copied room JSON (${(res.byteLength / 1024).toFixed(1)} KB)`);
      });
    }

    const refreshJsonBtn = document.getElementById('btn-refresh-json');
    if (refreshJsonBtn) {
      refreshJsonBtn.addEventListener('click', () => {
        const res = exportRoomJson(this._collectExportState());
        const ta = document.getElementById('export-json-textarea');
        if (ta) ta.value = res.json;
        this._setExportStatus(`Synced live room JSON (${this.room.walls.length} walls, ${this.sources.length} source${this.sources.length > 1 ? 's' : ''})`, true);
      });
    }

    const importFileBtn = document.getElementById('btn-import-json-file');
    const importFileInput = document.getElementById('import-json-input');
    if (importFileBtn && importFileInput) {
      importFileBtn.addEventListener('click', () => importFileInput.click());
      importFileInput.addEventListener('change', async () => {
        const file = importFileInput.files && importFileInput.files[0];
        importFileInput.value = '';
        if (!file) return;
        try {
          const text = await file.text();
          const ta = document.getElementById('export-json-textarea');
          if (ta) ta.value = text;
          this.applyImportedRoomJson(text);
        } catch (_) {
          this._setExportStatus(`Could not read "${file.name}". Please select a valid .json file.`, false);
        }
      });
    }

    const applyJsonBtn = document.getElementById('btn-import-json-apply');
    if (applyJsonBtn) {
      applyJsonBtn.addEventListener('click', () => {
        const ta = document.getElementById('export-json-textarea');
        this.applyImportedRoomJson(ta ? ta.value : '');
      });
    }
  }

  _collectExportState() {
    const wetSlider = document.getElementById('wet-slider');
    const wetMix = wetSlider ? Number(wetSlider.value) / 100 : 0.78;
    return {
      room: this.room,
      sources: this.sources,
      ensemblePreset: this.ensemblePreset,
      selectedSourceId: this.selectedSourceId,
      rayResult: this.rayResult,
      acoustics: this.acoustics,
      irData: this.irData,
      modalAnalysis: this.modalAnalysis,
      hrtfMode: this.hrtfMode,
      settings: {
        hrtfMode: this.hrtfMode,
        sourceElevationDeg: this.sourceElevationDeg,
        engineMode: this.engineMode,
        dispersionMode: this.dispersionMode,
        bandView: this.bandView,
        waveType: this.waveType,
        toneFreq: this.toneFreq,
        wetMix,
        showWavefield: this.showWavefield,
        showHeatmap: this.showHeatmap,
        showRays: this.showRays,
        showModes: this.showModes,
        splitCompare: this.splitCompare,
        activeAudioMode: this.activeAudioMode,
      },
    };
  }

  _triggerFileDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2500);
  }

  async _copyTextToClipboard(text, successMsg) {
    try {
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        this._setExportStatus(successMsg, true);
        return true;
      }
    } catch (_) {
      // Fallback below
    }
    this._setExportStatus(`${successMsg} (ready in editor / download)`, true);
    return false;
  }

  _setExportStatus(message, isOk = true) {
    const el = document.getElementById('export-io-status');
    if (!el) return;
    if (!message) {
      el.style.display = 'none';
      el.textContent = '';
      el.classList.remove('is-ok', 'is-err');
      return;
    }
    el.textContent = message;
    el.classList.toggle('is-ok', Boolean(isOk));
    el.classList.toggle('is-err', !isOk);
    el.style.display = 'block';
  }

  openExportModal() {
    const modal = document.getElementById('export-modal');
    if (!modal) return;
    this.exportModalOpen = true;
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    this._setExportStatus('', true);
    this._syncExportModalUI(true);
  }

  closeExportModal() {
    const modal = document.getElementById('export-modal');
    if (!modal) return;
    this.exportModalOpen = false;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
  }

  _buildCurrentSvgExport() {
    return exportRoomSvg(this._collectExportState(), {
      includeRays: this.exportSvgRays,
      theme: this.exportSvgTheme,
      hrtfMode: this.hrtfMode,
    });
  }

  _syncExportModalUI(refreshJsonText = false) {
    const roomPill = document.getElementById('export-room-pill');
    if (roomPill && this.room) {
      roomPill.textContent = this.room.name || 'Custom Room';
    }

    document.querySelectorAll('[data-irformat]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.irformat === this.exportIrFormat);
    });
    document.querySelectorAll('[data-irrate]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.irrate) === this.exportIrSampleRate);
    });
    document.querySelectorAll('[data-irprofile]').forEach((btn) => {
      const isUntreated = btn.dataset.irprofile === 'untreated';
      const active = btn.dataset.irprofile === this.exportIrProfile;
      btn.classList.toggle('active-teal', active && !isUntreated);
      btn.classList.toggle('active-orange', active && isUntreated);
    });

    const specEl = document.getElementById('export-ir-spec');
    if (specEl) {
      const targetAc = this.exportIrProfile === 'untreated' ? this.acousticsUntreated : this.acoustics;
      const rt = targetAc ? targetAc.rt60Eyring : 1.0;
      const dur = Math.max(0.35, Math.min(4.5, rt * 1.18));
      const bytesPerSample = this.exportIrFormat === 'float32' ? 4 : 3;
      const estKb = ((dur * this.exportIrSampleRate * 2 * bytesPerSample + 44) / 1024).toFixed(0);
      const fmtLabel = this.exportIrFormat === 'float32' ? '32-bit IEEE Float' : '24-bit PCM';
      const rateLabel = this.exportIrSampleRate === 44100 ? '44.1 kHz' : '48 kHz';
      const hrtfLabel = this.hrtfMode === 'simple' ? 'Simple ITD/ILD' : 'KEMAR 3D';
      const profLabel = this.exportIrProfile === 'untreated' ? 'Bare' : 'Treated';
      specEl.textContent = `Stereo 2ch · ${rateLabel} · ${fmtLabel} · -1.0 dBFS · ${dur.toFixed(2)}s (~${estKb} KB) · ${hrtfLabel} · ${profLabel}`;
    }

    const svgRaysBtn = document.getElementById('btn-svg-rays');
    if (svgRaysBtn) svgRaysBtn.classList.toggle('active', this.exportSvgRays);
    document.querySelectorAll('[data-svgtheme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.svgtheme === this.exportSvgTheme);
    });

    const preview = document.getElementById('export-svg-preview');
    if (preview) {
      const svgRes = this._buildCurrentSvgExport();
      this._lastExportSvg = svgRes;
      preview.innerHTML = svgRes.svg;
    }

    if (refreshJsonText) {
      const ta = document.getElementById('export-json-textarea');
      if (ta) {
        ta.value = exportRoomJson(this._collectExportState()).json;
      }
    }
  }

  downloadRoomIrWav() {
    try {
      const isUntreated = this.exportIrProfile === 'untreated';
      const targetRoom = isUntreated
        ? {
            ...this.room,
            walls: this.wallsUntreated,
            floorMaterial: this.room.untreatedFloorMaterial || 'concrete',
            ceilingMaterial: this.room.untreatedCeilingMaterial || 'concrete',
          }
        : this.room;

      const res = exportRoomIrWav(
        {
          room: targetRoom,
          rayResult: isUntreated ? this.rayResultUntreated : this.rayResult,
          acoustics: isUntreated ? this.acousticsUntreated : this.acoustics,
          irData: isUntreated ? this.irDataUntreated : this.irData,
        },
        {
          sampleRate: this.exportIrSampleRate,
          format: this.exportIrFormat,
          hrtfMode: this.hrtfMode,
          targetPeakDbFs: -1.0,
          profileTag: isUntreated ? 'bare' : 'treated',
        }
      );

      const blob = new Blob([res.buffer], { type: res.mimeType });
      this._triggerFileDownload(blob, res.filename);
      const kb = (res.byteLength / 1024).toFixed(1);
      this._setExportStatus(
        `Exported ${res.filename} (${res.formatLabel}, ${res.sampleRate} Hz, ${res.durationSec.toFixed(2)}s, peak ${res.peakDbFs.toFixed(2)} dBFS, ${kb} KB)`,
        true
      );
      return res;
    } catch (err) {
      this._setExportStatus(`WAV export failed: ${err && err.message ? err.message : 'unknown error'}`, false);
      return null;
    }
  }

  downloadRoomSvg() {
    try {
      const res = this._buildCurrentSvgExport();
      this._lastExportSvg = res;
      const blob = new Blob([res.svg], { type: res.mimeType });
      this._triggerFileDownload(blob, res.filename);
      this._setExportStatus(
        `Exported ${res.filename} (${res.width}×${res.height}, 36 px/m, ${(res.byteLength / 1024).toFixed(1)} KB)`,
        true
      );
      return res;
    } catch (err) {
      this._setExportStatus(`SVG export failed: ${err && err.message ? err.message : 'unknown error'}`, false);
      return null;
    }
  }

  downloadRoomJson() {
    try {
      const res = exportRoomJson(this._collectExportState());
      const ta = document.getElementById('export-json-textarea');
      if (ta) ta.value = res.json;
      const blob = new Blob([res.json], { type: res.mimeType });
      this._triggerFileDownload(blob, res.filename);
      this._setExportStatus(
        `Exported ${res.filename} (${this.room.walls.length} walls, ${this.sources.length} source${this.sources.length > 1 ? 's' : ''}, ${(res.byteLength / 1024).toFixed(1)} KB)`,
        true
      );
      return res;
    } catch (err) {
      this._setExportStatus(`JSON export failed: ${err && err.message ? err.message : 'unknown error'}`, false);
      return null;
    }
  }

  applyImportedRoomJson(rawJson) {
    const res = importRoomJson(rawJson);
    if (!res.ok) {
      this._setExportStatus(`Import rejected: ${res.error}`, false);
      return res;
    }

    this._pushWallUndo();
    this.room = res.room;
    this.presetId = res.room.id || 'imported';
    this.sources = res.sources;
    this.ensemblePreset = res.ensemblePreset;
    this.selectedSourceId = res.selectedSourceId;

    this.optSnapshot = null;
    this.optLastResult = null;
    this.optIsBare = !this.room.walls.some((w) => w.isTreatment);
    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this.modeExciting = false;
    this._interiorAirMask = null;
    this._interiorAirMaskVersion = -1;

    // Restore active acoustic/HRTF/FDTD settings
    const s = res.settings || {};
    this.hrtfMode = s.hrtfMode === 'simple' ? 'simple' : 'kemar';
    this.sourceElevationDeg = s.sourceElevationDeg ?? (this.sources[0] ? this.sources[0].elevationDeg : 0);
    this.waveType = s.waveType || 'ricker';
    this.toneFreq = s.toneFreq || 380;
    this.showWavefield = s.showWavefield !== false;
    this.showHeatmap = s.showHeatmap !== false;
    this.showRays = s.showRays !== false;
    this.showModes = Boolean(s.showModes);

    const desiredDisp = s.dispersionMode === 'triband' ? 'triband' : 'single';
    const desiredBand = s.bandView || 'rgb';
    const desiredEngine = s.engineMode === 'cpu' ? 'cpu' : this.gpuSupported ? 'webgl2' : 'cpu';
    if (desiredDisp !== this.dispersionMode || desiredEngine !== this.engineMode) {
      this.dispersionMode = desiredDisp;
      this.bandView = desiredBand;
      this._initSolverBackend(desiredEngine, this.dispersionMode);
    } else {
      this.bandView = desiredBand;
    }

    // Sync audio wet/dry mix & layer buttons
    const wetSlider = document.getElementById('wet-slider');
    const wetVal = document.getElementById('wet-val');
    if (wetSlider && typeof s.wetMix === 'number') {
      const pct = Math.round(s.wetMix * 100);
      wetSlider.value = String(pct);
      if (wetVal) wetVal.textContent = `${pct}%`;
      this.binaural.setWetMix(s.wetMix);
    }

    const syncToggleClass = (id, flag) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active', Boolean(flag));
    };
    syncToggleClass('toggle-wave', this.showWavefield);
    syncToggleClass('toggle-heat', this.showHeatmap);
    syncToggleClass('toggle-rays', this.showRays);
    syncToggleClass('toggle-modes', this.showModes);

    document.querySelectorAll('[data-wavetype]').forEach((b) =>
      b.classList.toggle('active', b.dataset.wavetype === this.waveType)
    );
    const freqSlider = document.getElementById('freq-slider');
    if (freqSlider) freqSlider.value = String(Math.round(this.toneFreq));

    document.querySelectorAll('.preset-btn').forEach((el) => {
      el.classList.toggle('active', el.dataset.preset === this.presetId);
    });
    this.camera3D = createCamera3D(
      this.room,
      this.viewMode === VIEW_MODES.POV_WALK ? VIEW_MODES.POV_WALK : VIEW_MODES.ISO_3D
    );
    this._updateBottomCaption();

    this._syncSelectedSourceToRoom();
    this._syncGeometryToFDTD(true);
    this._recomputeAcoustics(true);
    this._prewarmField();

    this._syncEngineUI();
    this._syncDispersionUI();
    this._syncEnsembleUI();
    this._syncHrtfUI();
    this._syncCadPrimitivesUI();
    this._syncOptimizerUI();
    this._syncModesUI();
    this._syncExportModalUI(true);

    this._setExportStatus(
      `Imported "${this.room.name}" (${this.room.walls.length} walls, ${this.sources.length} source${this.sources.length > 1 ? 's' : ''}, H=${this.room.ceilingHeight.toFixed(1)}m)`,
      true
    );
    return res;
  }

  /* ── M20: Interactive Guided Acoustics Masterclass & Scored Challenges ─── */

  _bindChallengesUI() {
    const openBtn = document.getElementById('btn-open-challenges');
    const closeBtn = document.getElementById('btn-close-challenges');
    const backdrop = document.getElementById('challenges-modal-backdrop');
    if (openBtn) openBtn.addEventListener('click', () => this.openChallengesModal());
    if (closeBtn) closeBtn.addEventListener('click', () => this.closeChallengesModal());
    if (backdrop) backdrop.addEventListener('click', () => this.closeChallengesModal());

    const launchBtn = document.getElementById('btn-ch-launch');
    if (launchBtn) {
      launchBtn.addEventListener('click', () => this.launchChallenge(this.selectedChallengeId, true));
    }

    const lessonBtn = document.getElementById('btn-ch-toggle-lesson');
    if (lessonBtn) {
      lessonBtn.addEventListener('click', () => {
        this.challengeShowLesson = !this.challengeShowLesson;
        this._syncChallengesModalUI();
      });
    }

    const resetOneBtn = document.getElementById('btn-ch-reset-one');
    if (resetOneBtn) {
      resetOneBtn.addEventListener('click', () => this.resetSingleChallenge(this.selectedChallengeId));
    }

    const resetAllBtn = document.getElementById('btn-ch-reset-all');
    if (resetAllBtn) {
      resetAllBtn.addEventListener('click', () => this.resetAllChallengeProgress());
    }

    // Floating Active Challenge Banner controls
    const bannerHintBtn = document.getElementById('btn-ch-banner-hint');
    if (bannerHintBtn) {
      bannerHintBtn.addEventListener('click', () => {
        this.challengeBannerShowHint = !this.challengeBannerShowHint;
        this._syncChallengeBannerUI();
      });
    }
    const bannerResetBtn = document.getElementById('btn-ch-banner-reset');
    if (bannerResetBtn) {
      bannerResetBtn.addEventListener('click', () => this.resetActiveChallenge());
    }
    const bannerModalBtn = document.getElementById('btn-ch-banner-modal');
    if (bannerModalBtn) {
      bannerModalBtn.addEventListener('click', () => this.openChallengesModal(this.activeChallengeId));
    }
    const bannerExitBtn = document.getElementById('btn-ch-banner-exit');
    if (bannerExitBtn) {
      bannerExitBtn.addEventListener('click', () => this.exitActiveChallenge());
    }
  }

  openChallengesModal(challengeId = null) {
    const modal = document.getElementById('challenges-modal');
    if (!modal) return;
    if (challengeId && getChallengeById(challengeId)) {
      this.selectedChallengeId = challengeId;
    } else if (this.activeChallengeId && getChallengeById(this.activeChallengeId)) {
      this.selectedChallengeId = this.activeChallengeId;
    }
    this.challengeModalOpen = true;
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    this._syncChallengesModalUI();
  }

  closeChallengesModal() {
    const modal = document.getElementById('challenges-modal');
    if (!modal) return;
    this.challengeModalOpen = false;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
  }

  selectChallenge(challengeId) {
    if (!getChallengeById(challengeId)) return;
    this.selectedChallengeId = challengeId;
    this._syncChallengesModalUI();
  }

  launchChallenge(challengeId, closeModal = true) {
    const setup = launchChallengeSetup(challengeId);
    if (!setup) return null;

    this.activeChallengeId = setup.challengeId;
    this.selectedChallengeId = setup.challengeId;
    this.challengeBannerShowHint = false;
    this._challengeCovCacheKey = '';
    this._challengeCovCache = null;

    // Apply exact challenge room, preset, ensemble, HRTF, optimizer profile & layer settings
    this.presetId = setup.presetId;
    this.room = setup.room;
    this.wallsUntreated = resolveWallsForMode(this.room.walls, 'untreated');
    this.wallUndoStack = [];
    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this.modeExciting = false;
    this._interiorAirMask = null;
    this._interiorAirMaskVersion = -1;
    this.optSnapshot = null;
    this.optLastResult = null;
    this.optIsBare = !this.room.walls.some((w) => w.isTreatment);

    this.ensemblePreset = setup.ensemblePreset || 'solo';
    this.sources = setup.sources;
    this.selectedSourceId = this.sources[0] ? this.sources[0].id : 'S1';
    this._syncSelectedSourceToRoom();

    this.hrtfMode = setup.hrtfMode === 'simple' ? 'simple' : 'kemar';
    this.splitCompare = Boolean(setup.splitCompare);
    const splitBtn = document.getElementById('btn-split');
    if (splitBtn) splitBtn.classList.toggle('active-split', this.splitCompare);

    if (setup.optProfileId) {
      this.setOptimizerProfile(setup.optProfileId);
    }

    if (setup.coverageMetric) {
      this.coverageMetric = setup.coverageMetric;
    }
    this.showCoverage = Boolean(setup.showCoverage);

    this.viewMode = VIEW_MODES.PLAN_2D;
    this.camera3D = createCamera3D(this.room, VIEW_MODES.ISO_3D);

    document.querySelectorAll('.preset-btn').forEach((el) => {
      el.classList.toggle('active', el.dataset.preset === this.presetId);
    });

    if (!this.binaural.isPlaying && this.room.defaultStem) {
      this.binaural.currentStemId = this.room.defaultStem;
      const sel = document.getElementById('stem-select');
      if (sel) sel.value = this.room.defaultStem;
    }

    if (setup.recommendedTool) {
      this.setTool(setup.recommendedTool);
    }

    this._syncGeometryToFDTD(true);
    this._recomputeAcoustics(true);
    this._prewarmField();

    this._syncViewModeUI();
    this._updateBottomCaption();
    this._syncEnsembleUI();
    this._syncHrtfUI();
    this._syncOptimizerUI();
    this._syncCadPrimitivesUI();
    this._syncAudioUI(this.binaural.isPlaying);

    if (closeModal) {
      this.closeChallengesModal();
      if (window.innerWidth < 768) {
        const leftDock = document.getElementById('left-dock');
        const leftBtn = document.getElementById('btn-collapse-left');
        if (leftDock && !leftDock.classList.contains('collapsed')) {
          leftDock.classList.add('collapsed');
          if (leftBtn) leftBtn.textContent = 'Tools';
          this._resizeStage();
        }
      }
    } else {
      this._syncChallengesModalUI();
    }

    return this.activeChallengeEval;
  }

  resetActiveChallenge() {
    if (!this.activeChallengeId) return;
    this.launchChallenge(this.activeChallengeId, false);
  }

  exitActiveChallenge() {
    this.activeChallengeId = null;
    this.activeChallengeEval = null;
    this.challengeBannerShowHint = false;
    this._syncChallengeBannerUI();
    this._syncChallengesDockBadge();
    if (this.challengeModalOpen) {
      this._syncChallengesModalUI();
    }
  }

  resetSingleChallenge(challengeId) {
    if (!getChallengeById(challengeId)) return;
    this.challengeProgress = resetChallengeProgress(challengeId);
    if (this.activeChallengeId === challengeId) {
      this.launchChallenge(challengeId, false);
    } else {
      this._syncChallengesDockBadge();
      this._syncChallengesModalUI();
    }
  }

  resetAllChallengeProgress() {
    this.challengeProgress = resetChallengeProgress(null);
    this._syncChallengesDockBadge();
    this._syncChallengeBannerUI();
    this._syncChallengesModalUI();
  }

  _getChallengeCoverageScan() {
    if (this.coverageScan) return this.coverageScan;
    if (!this.room || !this.acoustics) return null;
    const srcSig = (this.sources || [])
      .map((s) => `${s.id}:${s.x.toFixed(2)},${s.y.toFixed(2)},${s.muted ? 0 : 1}`)
      .join('|');
    const key = `${this.presetId}:${this.geometryVersion}:${srcSig}`;
    if (this._challengeCovCache && this._challengeCovCacheKey === key) {
      return this._challengeCovCache;
    }
    const scan = computeAudienceCoverageScan(this.room, this.acoustics, {
      sources: this.sources,
      sourceElevationDeg: this.sourceElevationDeg,
    });
    this._challengeCovCacheKey = key;
    this._challengeCovCache = scan;
    return scan;
  }

  _buildChallengeEvalState(needsCoverage = false) {
    return {
      room: this.room,
      acoustics: this.acoustics,
      rayResult: this.rayResult,
      irData: this.irData,
      coverageScan: needsCoverage ? this._getChallengeCoverageScan() : this.coverageScan,
      sources: this.sources,
      hrtfMode: this.hrtfMode,
      modalAnalysis: this.modalAnalysis,
    };
  }

  _evaluateActiveChallenge() {
    if (this.activeChallengeId && this.room && this.acoustics) {
      const needsCov =
        this.activeChallengeId === 'atrium-flutter' ||
        this.activeChallengeId === 'mastering-bass' ||
        this.activeChallengeId === 'vienna-qrd';
      const ev = evaluateChallenge(
        this.activeChallengeId,
        this._buildChallengeEvalState(needsCov)
      );
      this.activeChallengeEval = ev;
      if (ev.validRoom) {
        this.challengeProgress = recordChallengeAttempt(ev);
      }
      this._syncChallengeBannerUI();
      this._syncChallengesDockBadge();
    }
    if (this.challengeModalOpen) {
      this._syncChallengesModalUI();
    }
  }

  _formatStars(count) {
    const n = Math.max(0, Math.min(3, Math.round(Number(count) || 0)));
    return '★'.repeat(n) + '☆'.repeat(3 - n);
  }

  _gradeClass(grade) {
    if (grade === 'S') return 'is-s';
    if (grade === 'A') return 'is-a';
    if (grade === 'B') return 'is-b';
    return 'is-c';
  }

  _syncChallengesDockBadge() {
    const sub = document.getElementById('challenges-dock-sub');
    const btn = document.getElementById('btn-open-challenges');
    const sum = summarizeChallengeProgress(this.challengeProgress);
    if (sub) {
      if (this.activeChallengeEval) {
        sub.textContent = `${this.activeChallengeEval.passedCount}/${this.activeChallengeEval.totalObjectives} Live · ${sum.completedCount}/${sum.totalCount}`;
      } else {
        sub.textContent = `${sum.completedCount}/${sum.totalCount} · ★ ${sum.totalStars}/${sum.maxStars}`;
      }
    }
    if (btn) {
      btn.classList.toggle('is-active-ch', Boolean(this.activeChallengeId));
    }
  }

  _syncChallengeBannerUI() {
    const banner = document.getElementById('challenge-live-banner');
    if (!banner) return;
    if (!this.activeChallengeId || !this.activeChallengeEval) {
      banner.style.display = 'none';
      return;
    }

    const ev = this.activeChallengeEval;
    banner.style.display = 'flex';
    banner.classList.toggle('is-completed', Boolean(ev.completed));

    const gradeEl = document.getElementById('ch-banner-grade');
    const titleEl = document.getElementById('ch-banner-title');
    const scoreEl = document.getElementById('ch-banner-score');
    const objsEl = document.getElementById('ch-banner-objectives');
    const hintBtn = document.getElementById('btn-ch-banner-hint');
    const hintBox = document.getElementById('ch-banner-hint-box');
    const hintText = document.getElementById('ch-banner-hint-text');
    const lessonText = document.getElementById('ch-banner-lesson-text');

    if (gradeEl) {
      gradeEl.textContent = ev.grade;
      gradeEl.className = `ch-grade-pill ${this._gradeClass(ev.grade)}`;
    }
    if (titleEl) {
      titleEl.textContent = ev.completed ? `✓ ${ev.shortTitle || ev.title}` : ev.shortTitle || ev.title;
    }
    if (scoreEl) {
      scoreEl.textContent = `${ev.score} pts · ${this._formatStars(ev.stars)}`;
    }

    if (objsEl) {
      objsEl.innerHTML = '';
      for (let i = 0; i < ev.objectives.length; i++) {
        const obj = ev.objectives[i];
        const pill = document.createElement('span');
        pill.className = 'ch-obj-pill' + (obj.passed ? ' is-pass' : '');
        pill.title = `${obj.label} (Current: ${obj.currentText} · Target: ${obj.targetText})`;

        const dot = document.createElement('span');
        dot.className = 'ch-obj-pill-dot';
        dot.textContent = obj.passed ? '✓' : '○';
        pill.appendChild(dot);

        const lbl = document.createElement('span');
        lbl.className = 'ch-obj-pill-lbl';
        lbl.textContent = obj.label;
        pill.appendChild(lbl);

        const val = document.createElement('span');
        val.className = 'ch-obj-pill-val';
        val.textContent = obj.currentText;
        pill.appendChild(val);

        objsEl.appendChild(pill);
      }
    }

    if (hintBtn) {
      hintBtn.classList.toggle('active', this.challengeBannerShowHint);
    }
    if (hintBox) {
      hintBox.style.display = this.challengeBannerShowHint ? 'flex' : 'none';
    }
    if (hintText) {
      hintText.textContent = `Hint: ${ev.activeHint}`;
    }
    if (lessonText) {
      lessonText.textContent = `${ev.lessonTitle}: ${ev.physicsLesson}`;
    }
  }

  _syncChallengesModalUI() {
    const sum = summarizeChallengeProgress(this.challengeProgress);
    const sumPill = document.getElementById('challenges-summary-pill');
    if (sumPill) {
      sumPill.textContent = `${sum.completedCount} / ${sum.totalCount} Solved · ★ ${sum.totalStars}/${sum.maxStars}`;
    }

    const listEl = document.getElementById('challenges-list');
    if (listEl) {
      listEl.innerHTML = '';
      for (let i = 0; i < CHALLENGES.length; i++) {
        const ch = CHALLENGES[i];
        const rec = this.challengeProgress[ch.id];
        const isSel = ch.id === this.selectedChallengeId;
        const isActive = ch.id === this.activeChallengeId;
        const isDone = Boolean(rec && rec.completed);

        const item = document.createElement('button');
        item.type = 'button';
        item.className =
          'ch-list-item' +
          (isSel ? ' is-selected' : '') +
          (isDone ? ' is-completed' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', isSel ? 'true' : 'false');
        item.addEventListener('click', () => this.selectChallenge(ch.id));

        const top = document.createElement('div');
        top.className = 'ch-list-top';

        const num = document.createElement('span');
        num.className = 'ch-list-num';
        num.textContent = `CHALLENGE 0${ch.index} · ${ch.difficulty.toUpperCase()}`;
        top.appendChild(num);

        const rightBadge = document.createElement('span');
        if (isDone && rec) {
          rightBadge.className = `ch-grade-pill ${this._gradeClass(rec.bestGrade)}`;
          rightBadge.textContent = rec.bestGrade;
        } else {
          rightBadge.className = 'ch-list-stars';
          rightBadge.textContent = isActive ? 'LIVE' : 'NEW';
        }
        top.appendChild(rightBadge);
        item.appendChild(top);

        const title = document.createElement('div');
        title.className = 'ch-list-title';
        title.textContent = ch.title;
        item.appendChild(title);

        const foot = document.createElement('div');
        foot.className = 'ch-list-foot';
        const tagsSpan = document.createElement('span');
        tagsSpan.textContent = ch.subsystemTags.join(' · ');
        foot.appendChild(tagsSpan);

        const starSpan = document.createElement('span');
        starSpan.className = isActive && !isDone ? 'ch-list-active-tag' : 'ch-list-stars';
        starSpan.textContent = rec ? this._formatStars(rec.bestStars) : isActive ? '● ACTIVE' : '☆☆☆';
        foot.appendChild(starSpan);

        item.appendChild(foot);
        listEl.appendChild(item);
      }
    }

    const ch = getChallengeById(this.selectedChallengeId) || CHALLENGES[0];
    if (!ch) return;

    const isSelectedActive = this.activeChallengeId === ch.id && this.activeChallengeEval;
    const rec = this.challengeProgress[ch.id] || null;
    const canEvalLive = Boolean(
      this.room && ch.allowedPresets && ch.allowedPresets.includes(this.room.id)
    );

    let liveEval = null;
    if (isSelectedActive) {
      liveEval = this.activeChallengeEval;
    } else if (canEvalLive && this.acoustics) {
      const needsCov =
        ch.id === 'atrium-flutter' || ch.id === 'mastering-bass' || ch.id === 'vienna-qrd';
      liveEval = evaluateChallenge(ch.id, this._buildChallengeEvalState(needsCov));
    } else {
      // Preview baseline objectives cleanly without mutating live room
      const previewSetup = launchChallengeSetup(ch.id);
      liveEval = evaluateChallenge(ch.id, previewSetup);
    }

    const presetNames = {
      atrium: 'Modern Glass Atrium',
      whispering: 'Whispering Gallery Ellipse',
      mastering: 'Mastering Studio',
      vienna: 'Vienna Shoebox Hall',
      cathedral: 'Gothic Cathedral Nave',
    };

    const diffEl = document.getElementById('ch-detail-diff');
    const presetEl = document.getElementById('ch-detail-preset');
    const tagsEl = document.getElementById('ch-detail-tags');
    const titleEl = document.getElementById('ch-detail-title');
    const sumEl = document.getElementById('ch-detail-summary');
    const gradeEl = document.getElementById('ch-detail-grade');
    const scoreEl = document.getElementById('ch-detail-score');
    const starsEl = document.getElementById('ch-detail-stars');
    const statusTag = document.getElementById('ch-detail-status-tag');
    const objsEl = document.getElementById('ch-detail-objectives');
    const launchLbl = document.getElementById('btn-ch-launch-label');
    const lessonBtn = document.getElementById('btn-ch-toggle-lesson');
    const lessonCard = document.getElementById('ch-lesson-card');
    const hintEl = document.getElementById('ch-detail-hint');
    const lessonTitleEl = document.getElementById('ch-detail-lesson-title');
    const lessonBodyEl = document.getElementById('ch-detail-lesson-body');

    if (diffEl) diffEl.textContent = ch.difficulty;
    if (presetEl) {
      presetEl.textContent =
        ch.id === 'quartet-spatial'
          ? 'Vienna Hall / Cathedral'
          : presetNames[ch.presetId] || ch.presetId;
    }
    if (tagsEl) {
      tagsEl.innerHTML = '';
      for (const t of ch.subsystemTags) {
        const sp = document.createElement('span');
        sp.className = 'ch-sub-tag';
        sp.textContent = t;
        tagsEl.appendChild(sp);
      }
    }
    if (titleEl) titleEl.textContent = ch.title;
    if (sumEl) sumEl.textContent = ch.summary;

    const showBest = !canEvalLive && rec && rec.completed;
    const dispGrade = showBest ? rec.bestGrade : liveEval.grade;
    const dispScore = showBest ? rec.bestScore : liveEval.score;
    const dispStars = showBest ? rec.bestStars : liveEval.stars;

    if (gradeEl) {
      gradeEl.textContent = dispGrade;
      gradeEl.className = `ch-grade-pill is-lg ${this._gradeClass(dispGrade)}`;
    }
    if (scoreEl) {
      scoreEl.textContent = `${dispScore} / 100`;
    }
    if (starsEl) {
      starsEl.textContent = this._formatStars(dispStars);
    }
    if (statusTag) {
      const done = liveEval.completed || Boolean(rec && rec.completed);
      statusTag.textContent = liveEval.completed
        ? `PASSED · GRADE ${liveEval.grade}`
        : showBest
          ? `BEST: GRADE ${rec.bestGrade} (${rec.bestScore})`
          : canEvalLive
            ? `${liveEval.passedCount} / ${liveEval.totalObjectives} LIVE`
            : 'BASELINE PREVIEW';
      statusTag.classList.toggle('is-pass', done);
    }

    if (objsEl) {
      objsEl.innerHTML = '';
      for (let i = 0; i < liveEval.objectives.length; i++) {
        const obj = liveEval.objectives[i];
        const card = document.createElement('div');
        card.className = 'ch-obj-card' + (obj.passed ? ' is-pass' : '');

        const row = document.createElement('div');
        row.className = 'ch-obj-row';

        const left = document.createElement('div');
        left.className = 'ch-obj-left';
        const chk = document.createElement('span');
        chk.className = 'ch-obj-check';
        chk.textContent = obj.passed ? '✓' : String(i + 1);
        left.appendChild(chk);

        const lbl = document.createElement('span');
        lbl.className = 'ch-obj-title';
        lbl.textContent = obj.label;
        left.appendChild(lbl);
        row.appendChild(left);

        const met = document.createElement('span');
        met.className = 'ch-obj-metrics';
        met.textContent = obj.currentText;
        const tgt = document.createElement('span');
        tgt.textContent = `/ ${obj.targetText}`;
        met.appendChild(tgt);
        row.appendChild(met);
        card.appendChild(row);

        const track = document.createElement('div');
        track.className = 'ch-obj-bar-track';
        const fill = document.createElement('div');
        fill.className = 'ch-obj-bar-fill';
        fill.style.width = `${Math.round(obj.progress * 100)}%`;
        track.appendChild(fill);
        card.appendChild(track);

        objsEl.appendChild(card);
      }
    }

    if (launchLbl) {
      launchLbl.textContent = isSelectedActive ? 'Restart Challenge' : 'Launch Challenge';
    }
    if (lessonBtn) {
      lessonBtn.classList.toggle('active', this.challengeShowLesson);
    }
    if (lessonCard) {
      lessonCard.style.display = this.challengeShowLesson ? 'flex' : 'none';
    }
    if (hintEl) hintEl.textContent = liveEval.activeHint;
    if (lessonTitleEl) lessonTitleEl.textContent = `Physics Masterclass: ${ch.lessonTitle}`;
    if (lessonBodyEl) lessonBodyEl.textContent = ch.physicsLesson;
  }

  _selectMaterial(matId) {
    this.selectedMaterial = matId;
    const matList = document.getElementById('material-list');
    if (matList) {
      matList.querySelectorAll('.mat-btn').forEach((el) => {
        el.classList.toggle('active', el.dataset.mat === matId);
      });
    }
  }

  _pushWallUndo() {
    this.wallUndoStack.push(captureRoomSnapshot(this.room));
    if (this.wallUndoStack.length > 25) {
      this.wallUndoStack.shift();
    }
    this._syncCadPrimitivesUI();
  }

  undoLastWallEdit() {
    if (this.wallUndoStack.length === 0) return;
    const snap = this.wallUndoStack.pop();
    if (Array.isArray(snap)) {
      this.room.walls = snap;
    } else {
      restoreRoomSnapshot(this.room, snap);
    }
    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this._syncGeometryToFDTD(false);
    this._recomputeAcoustics(true);
    this._syncCadPrimitivesUI();
    this._syncOptimizerUI();
  }

  _syncCadPrimitivesUI() {
    const qrdBox = document.getElementById('cad-qrd-params');
    const arcBox = document.getElementById('cad-arc-params');
    const undoBtn = document.getElementById('btn-cad-undo');

    if (qrdBox) qrdBox.style.display = this.tool === 'qrd' ? 'flex' : 'none';
    if (arcBox) arcBox.style.display = this.tool === 'arc' ? 'flex' : 'none';
    if (undoBtn) {
      undoBtn.disabled = this.wallUndoStack.length === 0;
    }

    // QRD controls & acoustic bandwidth readout
    const spec = computeQRDSequence(this.qrdOrder, this.qrdFreqHz, { material: this.selectedMaterial });
    const bwBadge = document.getElementById('qrd-bw-badge');
    const freqVal = document.getElementById('qrd-freq-val');
    const freqSlider = document.getElementById('qrd-freq-slider');
    const depthVal = document.getElementById('qrd-depth-val');
    const flipBtn = document.getElementById('btn-qrd-flip');

    document.querySelectorAll('[data-qrd-n]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.qrdN) === this.qrdOrder);
    });
    if (freqVal) freqVal.textContent = `${this.qrdFreqHz} Hz`;
    if (freqSlider && Number(freqSlider.value) !== this.qrdFreqHz) {
      freqSlider.value = String(this.qrdFreqHz);
    }
    if (bwBadge) {
      const fLo = (spec.fLow / 1000).toFixed(2).replace(/0$/, '');
      const fHi = (spec.fHigh / 1000).toFixed(1);
      bwBadge.textContent = `${fLo}–${fHi}k`;
    }
    if (depthVal) {
      depthVal.textContent = `Max depth ${(spec.maxDepth * 100).toFixed(1)} cm`;
    }
    if (flipBtn) {
      flipBtn.classList.toggle('active-teal', this.qrdFlipNormal);
    }

    // Curved Arc controls & readout
    const arcBadge = document.getElementById('arc-mode-badge');
    const bulgeVal = document.getElementById('arc-bulge-val');
    const bulgeSlider = document.getElementById('arc-bulge-slider');

    document.querySelectorAll('[data-arc-mode]').forEach((btn) => {
      const isConcave = btn.dataset.arcMode === 'concave';
      const active = btn.dataset.arcMode === this.arcMode;
      btn.classList.toggle('active', active && !isConcave);
      btn.classList.toggle('active-amber', active && isConcave);
    });
    document.querySelectorAll('[data-arc-curve]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.arcCurve === this.arcCurveType);
    });
    if (arcBadge) {
      arcBadge.textContent = this.arcMode === 'concave' ? 'CONCAVE' : 'CONVEX';
      arcBadge.classList.toggle('is-amber', this.arcMode === 'concave');
    }
    const pct = Math.round(this.arcBulge * 100);
    if (bulgeVal) bulgeVal.textContent = `${pct}%`;
    if (bulgeSlider && Number(bulgeSlider.value) !== pct) {
      bulgeSlider.value = String(pct);
    }
  }

  setTool(toolId) {
    this.tool = toolId;
    document.querySelectorAll('[data-tool]').forEach((el) => {
      el.classList.toggle('active', el.dataset.tool === toolId);
    });
    this.drawDraft = null;
    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this.snapVertex = null;

    // Smart acoustic default: QRD diffusers are typically rigid timber/stone rather than open-cell foam
    if (toolId === 'qrd' && (this.selectedMaterial === 'foam' || this.selectedMaterial === 'velvet' || this.selectedMaterial === 'basstrap')) {
      this._selectMaterial('oak');
    }

    if (toolId === 'draw' || toolId === 'qrd' || toolId === 'arc') this.canvas.style.cursor = 'crosshair';
    else if (toolId === 'brush') this.canvas.style.cursor = 'cell';
    else if (toolId === 'erase') this.canvas.style.cursor = 'not-allowed';
    else if (toolId === 'pulse') this.canvas.style.cursor = 'crosshair';
    else this.canvas.style.cursor = 'default';

    this._syncCadPrimitivesUI();
  }

  setSplitCompare(enabled) {
    this.splitCompare = enabled;
    const splitBtn = document.getElementById('btn-split');
    splitBtn.classList.toggle('active-split', enabled);

    if (enabled) {
      // Synchronize untreated FDTD solver immediately so left & right halves share identical live pulses!
      this._syncGeometryToFDTD(true);
      this._recomputeAcoustics(true);
      this._prewarmField();
    } else {
      this.activeAudioMode = 'treated';
      document.getElementById('audio-mode-treated').classList.add('active-teal');
      document.getElementById('audio-mode-untreated').classList.remove('active-orange');
      this._syncBinauralIR();
      this._updateTelemetryDOM();
      this._renderCharts();
    }
  }

  loadPreset(presetId, prewarm = true) {
    this.presetId = presetId;
    this.room = clonePreset(presetId);
    this.wallsUntreated = resolveWallsForMode(this.room.walls, 'untreated');
    this.wallUndoStack = [];
    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this.modeExciting = false;
    this._interiorAirMask = null;
    this._interiorAirMaskVersion = -1;
    this.optSnapshot = null;
    this.optLastResult = null;
    this.optIsBare = false;
    this._syncCadPrimitivesUI();

    // Highlight active preset pill
    document.querySelectorAll('.preset-btn').forEach((el) => {
      el.classList.toggle('active', el.dataset.preset === presetId);
    });

    // Update 3D orbit/POV camera framing for the active architectural preset
    this.camera3D = createCamera3D(
      this.room,
      this.viewMode === VIEW_MODES.POV_WALK ? VIEW_MODES.POV_WALK : VIEW_MODES.ISO_3D
    );
    this._updateBottomCaption();

    // Update stem selection to suit the room (unless already playing user's chosen stem)
    if (!this.binaural.isPlaying && this.room.defaultStem) {
      this.binaural.currentStemId = this.room.defaultStem;
      const sel = document.getElementById('stem-select');
      if (sel) sel.value = this.room.defaultStem;
    }

    // Re-project active ensemble preset cleanly inside the new room's interior stage
    const modeToBuild =
      this.ensemblePreset === 'quartet' || this.ensemblePreset === 'chamber'
        ? this.ensemblePreset
        : 'solo';
    this.ensemblePreset = modeToBuild;
    this.sources = buildEnsemblePreset(modeToBuild, this.room, {
      defaultStem: this.room.defaultStem || this.binaural.currentStemId || 'cello',
      defaultFreq: this.toneFreq,
      defaultEl: modeToBuild === 'solo' ? this.sourceElevationDeg : 0,
    });
    this.selectedSourceId = this.sources[0].id;
    this._syncSelectedSourceToRoom();

    this._syncGeometryToFDTD(true);
    this._recomputeAcoustics(true);
    this._syncEnsembleUI();
    this._syncOptimizerUI();

    if (prewarm) {
      this._prewarmField();
    }
  }

  /* ── M13: Multi-Source Orchestra & Ensemble Management ──────────────────── */

  getSelectedSource() {
    if (!this.sources || this.sources.length === 0) return null;
    return this.sources.find((s) => s.id === this.selectedSourceId) || this.sources[0];
  }

  _syncSelectedSourceToRoom() {
    const sel = this.getSelectedSource();
    if (!sel) return;
    this.room.source.x = sel.x;
    this.room.source.y = sel.y;
    this.sourceElevationDeg = sel.elevationDeg || 0;
  }

  setEnsemblePreset(presetKey) {
    const valid = presetKey === 'quartet' || presetKey === 'chamber' ? presetKey : 'solo';
    this.ensemblePreset = valid;
    this.sources = buildEnsemblePreset(valid, this.room, {
      defaultStem: this.binaural.currentStemId || this.room.defaultStem || 'cello',
      defaultFreq: this.toneFreq,
      defaultEl: valid === 'solo' ? 0 : 0,
    });
    this.selectedSourceId = this.sources[0].id;
    this._syncSelectedSourceToRoom();

    this._ensembleCache.clear();
    this._ensembleCacheUntreated.clear();
    this._recomputeAcoustics(true);
    this._prewarmField();
    this._syncEnsembleUI();
    this._syncAudioUI(this.binaural.isPlaying);
  }

  addEnsembleSource() {
    if (this.sources.length >= MAX_ENSEMBLE_SOURCES) return;
    const slotIndex = getNextFreeSlotIndex(this.sources);
    const next = findNextSourcePosition(this.sources, this.room);
    const added = createEnsembleSource(
      slotIndex,
      {
        x: next.x,
        y: next.y,
        stemId: next.stemId,
        elevationDeg: next.elevationDeg,
      },
      this.room
    );
    this.sources.push(added);
    this.selectedSourceId = added.id;
    this.ensemblePreset = 'custom';
    this._syncSelectedSourceToRoom();

    this._recomputeAcoustics(true);
    this.fdtd.sources = [];
    this.fdtdUntreated.sources = [];
    this._emitEnsembleWave(this.waveType === 'sine' ? 2.2 : 2.8, this.waveType);
    this._syncEnsembleUI();
    this._syncAudioUI(this.binaural.isPlaying);
  }

  removeEnsembleSource(sourceId) {
    if (this.sources.length <= 1) return;
    this.sources = this.sources.filter((s) => s.id !== sourceId);
    this._ensembleCache.delete(sourceId);
    this._ensembleCacheUntreated.delete(sourceId);
    if (this.selectedSourceId === sourceId) {
      this.selectedSourceId = this.sources[0].id;
    }
    this.ensemblePreset = this.sources.length === 1 ? 'solo' : 'custom';
    this._syncSelectedSourceToRoom();

    this._recomputeAcoustics(true);
    this.fdtd.sources = [];
    this.fdtdUntreated.sources = [];
    this._emitEnsembleWave(this.waveType === 'sine' ? 2.2 : 2.8, this.waveType);
    this._syncEnsembleUI();
    this._syncAudioUI(this.binaural.isPlaying);
  }

  selectEnsembleSource(sourceId) {
    const found = this.sources.find((s) => s.id === sourceId);
    if (!found) return;
    this.selectedSourceId = found.id;
    this._syncSelectedSourceToRoom();

    // Update active telemetry/charts immediately from cached per-source ensemble results
    const trEntry = this.ensembleEntries.find((e) => e.id === found.id);
    const unEntry = this.ensembleEntriesUntreated.find((e) => e.id === found.id);
    if (trEntry && unEntry) {
      this.rayResult = trEntry.rayResult;
      this.irData = trEntry.irData;
      this.rayResultUntreated = unEntry.rayResult;
      this.irDataUntreated = unEntry.irData;
      this._updateTelemetryDOM();
      this._syncHrtfUI();
      this._renderCharts();
    } else {
      this._recomputeAcoustics(true);
    }

    const stemSel = document.getElementById('stem-select');
    if (stemSel && stemSel.value !== found.stemId) {
      stemSel.value = found.stemId;
    }
    this._syncEnsembleUI();
  }

  toggleMuteSource(sourceId) {
    const src = this.sources.find((s) => s.id === sourceId);
    if (!src) return;
    src.muted = !src.muted;
    this._syncBinauralIR();
    if (this.waveType === 'sine') {
      this._retriggerSineSources();
    }
    this._syncEnsembleUI();
    this._syncAudioUI(this.binaural.isPlaying);
    this._evaluateActiveChallenge();
  }

  setSourceStem(sourceId, stemId) {
    const src = this.sources.find((s) => s.id === sourceId);
    if (!src) return;
    const inst = getInstrumentSpec(stemId);
    src.stemId = inst.id;
    src.label = inst.shortName;
    if (this.sources.length > 1) {
      src.frequency = inst.defaultFreqHz;
    }
    if (src.id === this.selectedSourceId) {
      const stemSel = document.getElementById('stem-select');
      if (stemSel) stemSel.value = inst.id;
    }
    if (this.sources.length === 1) {
      this.binaural.setStem(inst.id);
    }
    this._syncBinauralIR();
    this._syncEnsembleUI();
  }

  _retriggerSineSources() {
    this.fdtd.sources = [];
    this.fdtdUntreated.sources = [];
    this._emitEnsembleWave(2.2, 'sine');
  }

  _syncEnsembleInspector() {
    const inspector = document.getElementById('ensemble-inspector');
    const sel = this.getSelectedSource();
    if (!inspector || !sel) return;

    const showInspector = this.sources.length > 1;
    inspector.style.display = showInspector ? 'block' : 'none';
    if (!showInspector) return;

    const titleEl = document.getElementById('inspector-title');
    const poseEl = document.getElementById('inspector-pose');
    const gainSlider = document.getElementById('src-gain-slider');
    const gainVal = document.getElementById('src-gain-val');
    const phaseSlider = document.getElementById('src-phase-slider');
    const phaseVal = document.getElementById('src-phase-val');
    const delaySlider = document.getElementById('src-delay-slider');
    const delayVal = document.getElementById('src-delay-val');
    const freqSlider = document.getElementById('src-freq-slider');
    const freqVal = document.getElementById('src-freq-val');

    if (titleEl) {
      titleEl.textContent = `${sel.badge} · ${sel.label}`;
      titleEl.style.color = sel.color;
    }
    if (poseEl) {
      const entry = this.ensembleEntries.find((e) => e.id === sel.id);
      const az = entry ? Math.round(entry.azimuthDeg) : 0;
      const el = Math.round(sel.elevationDeg || 0);
      poseEl.textContent = `AZ ${az > 0 ? '+' : ''}${az}° · EL ${el > 0 ? '+' : ''}${el}°`;
    }
    const gainPct = Math.round((sel.gain ?? 1) * 100);
    if (gainSlider) gainSlider.value = String(gainPct);
    if (gainVal) gainVal.textContent = `${gainPct}%`;

    const phase = Math.round(sel.phaseDeg || 0);
    if (phaseSlider) phaseSlider.value = String(phase);
    if (phaseVal) phaseVal.textContent = `${phase}°`;

    const delay = Math.round(sel.delayMs || 0);
    if (delaySlider) delaySlider.value = String(delay);
    if (delayVal) delayVal.textContent = `${delay} ms`;

    const freq = Math.round(sel.frequency || 380);
    if (freqSlider) freqSlider.value = String(freq);
    if (freqVal) freqVal.textContent = `${freq} Hz`;
  }

  _syncEnsembleUI() {
    const badge = document.getElementById('ensemble-badge');
    const addBtn = document.getElementById('btn-add-source');
    const listEl = document.getElementById('ensemble-source-list');

    const total = this.sources.length;
    const activeCount = this.sources.filter((s) => !s.muted && (s.gain ?? 1) > 0).length;

    if (badge) {
      badge.textContent =
        total === 1
          ? `1 / ${MAX_ENSEMBLE_SOURCES} SOLO`
          : `${activeCount}/${total} ACTIVE`;
      badge.classList.toggle('is-multi', total > 1);
    }

    document.querySelectorAll('[data-ensemble]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.ensemble === this.ensemblePreset);
    });

    if (addBtn) {
      addBtn.disabled = total >= MAX_ENSEMBLE_SOURCES;
    }

    if (listEl) {
      listEl.innerHTML = '';
      for (let i = 0; i < this.sources.length; i++) {
        const src = this.sources[i];
        const isSel = src.id === this.selectedSourceId;
        const row = document.createElement('div');
        row.className = 'ensemble-row' + (isSel ? ' is-selected' : '') + (src.muted ? ' is-muted' : '');
        row.dataset.sourceId = src.id;
        row.addEventListener('click', (evt) => {
          if (evt.target && (evt.target.tagName === 'SELECT' || evt.target.tagName === 'BUTTON')) return;
          this.selectEnsembleSource(src.id);
        });

        const pill = document.createElement('span');
        pill.className = 'source-badge-pill';
        pill.textContent = src.badge;
        pill.style.color = src.color;
        row.appendChild(pill);

        const selEl = document.createElement('select');
        selEl.className = 'ensemble-stem-select';
        selEl.setAttribute('aria-label', `${src.badge} Instrument Stem`);
        for (const inst of ENSEMBLE_INSTRUMENTS) {
          const opt = document.createElement('option');
          opt.value = inst.id;
          opt.textContent = inst.shortName;
          selEl.appendChild(opt);
        }
        selEl.value = src.stemId;
        selEl.addEventListener('change', () => {
          this.selectEnsembleSource(src.id);
          this.setSourceStem(src.id, selEl.value);
        });
        row.appendChild(selEl);

        const elRounded = Math.round(src.elevationDeg || 0);
        if (elRounded !== 0) {
          const elTag = document.createElement('span');
          elTag.className = 'ensemble-el-tag';
          elTag.textContent = `${elRounded > 0 ? '+' : ''}${elRounded}°`;
          row.appendChild(elTag);
        }

        const muteBtn = document.createElement('button');
        muteBtn.className = 'ensemble-icon-btn' + (src.muted ? ' is-muted' : '');
        muteBtn.textContent = 'M';
        muteBtn.title = src.muted ? `Unmute ${src.badge}` : `Mute ${src.badge}`;
        muteBtn.setAttribute('aria-label', muteBtn.title);
        muteBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          this.toggleMuteSource(src.id);
        });
        row.appendChild(muteBtn);

        if (total > 1) {
          const rmBtn = document.createElement('button');
          rmBtn.className = 'ensemble-icon-btn is-remove';
          rmBtn.textContent = '×';
          rmBtn.title = `Remove ${src.badge}`;
          rmBtn.setAttribute('aria-label', rmBtn.title);
          rmBtn.addEventListener('click', (evt) => {
            evt.stopPropagation();
            this.removeEnsembleSource(src.id);
          });
          row.appendChild(rmBtn);
        }

        listEl.appendChild(row);
      }
    }

    this._syncEnsembleInspector();
  }

  _syncGeometryToFDTD(resetFields = false) {
    this.geometryVersion++;
    this._ensembleCache.clear();
    this._ensembleCacheUntreated.clear();
    this.wallsUntreated = resolveWallsForMode(this.room.walls, 'untreated');
    if (resetFields) {
      this.fdtd.resetFields();
      this.fdtdUntreated.resetFields();
    }
    this.fdtd.rasterizeWalls(this.room.walls);
    this.fdtdUntreated.rasterizeWalls(this.wallsUntreated);
  }

  /**
   * Pre-warm FDTD with luminous expanding wavefronts so frame 0 looks immediately alive and breathtaking.
   */
  _prewarmField() {
    this.fdtd.resetFields();
    this.fdtdUntreated.resetFields();

    const stepScale = this.fdtd.nx / 240;

    if (this.waveType === 'sine') {
      this._emitEnsembleWave(2.2, 'sine');
      const sineSteps = Math.round(130 * stepScale);
      this.fdtd.step(sineSteps);
      if (this.splitCompare) this.fdtdUntreated.step(sineSteps);
    } else {
      // Launch primary pulse(s) and propagate into rich architectural reflections & multi-source interference fringes
      const isTri = this.dispersionMode === 'triband';
      this._emitEnsembleWave(2.8, 'ricker');
      const warmSteps = Math.round(((this.presetId === 'whispering' ? 215 : 138) + (isTri ? 36 : 0)) * stepScale);
      this.fdtd.step(warmSteps);
      if (this.splitCompare) this.fdtdUntreated.step(warmSteps);

      // Launch a crisp second wave so both outer reflected caustics & fresh bright source rings shine simultaneously
      this._emitEnsembleWave(2.5, 'ricker');
      const secondSteps = Math.round((isTri ? 66 : 38) * stepScale);
      this.fdtd.step(secondSteps);
      if (this.splitCompare) this.fdtdUntreated.step(secondSteps);
    }
    this.pulseTimer = 0.25;
  }

  _emitWaveAt(wx, wy, amplitude = 2.8, type = 'ricker') {
    const t = type || this.waveType;
    if (t === 'sine') {
      this.fdtd.addSource({ x: wx, y: wy, type: 'sine', amplitude, frequency: this.toneFreq });
      this.fdtdUntreated.addSource({ x: wx, y: wy, type: 'sine', amplitude, frequency: this.toneFreq });
    } else {
      this.fdtd.injectPulse(wx, wy, amplitude, t, this.toneFreq);
      this.fdtdUntreated.injectPulse(wx, wy, amplitude, t, this.toneFreq);
    }
  }

  _emitEnsembleWave(amplitude = 2.8, type = null) {
    const t = type || this.waveType;
    const opts = {
      type: t,
      baseAmplitude: amplitude,
      defaultFrequency: this.toneFreq,
      frequencyOverride: this.modeExciting || this.sources.length === 1 ? this.toneFreq : undefined,
      normalizeEnsembleGain: true,
    };
    injectEnsembleSources(this.fdtd, this.sources, opts);
    injectEnsembleSources(this.fdtdUntreated, this.sources, opts);
  }

  /* ── M15: Room Eigenmodes, Schroeder Crossover & Standing-Wave Modal Controls ── */

  _getSelectedMode() {
    if (!this.modalAnalysis || !this.selectedModeId) return null;
    return (
      this.modalAnalysis.displayModes.find((m) => m.id === this.selectedModeId) ||
      this.modalAnalysis.allModes.find((m) => m.id === this.selectedModeId) ||
      null
    );
  }

  _rebuildActiveModeField() {
    if (!this.showModes || !this.modalAnalysis) {
      this.activeModeField = null;
      return;
    }
    let mode = this._getSelectedMode();
    if (!mode && this.modalAnalysis.displayModes.length > 0) {
      mode = this.modalAnalysis.displayModes[0];
      this.selectedModeId = mode.id;
    }
    if (!mode) {
      this.activeModeField = null;
      return;
    }

    const gridNx = 160;
    const gridNy = 100;
    if (!this._interiorAirMask || this._interiorAirMaskVersion !== this.geometryVersion) {
      this._interiorAirMask = buildInteriorAirMask(this.room, gridNx, gridNy, {
        box: this.modalAnalysis.box,
        solidMask: this.fdtd ? this.fdtd.solidMask : null,
        solidNx: this.fdtd ? this.fdtd.nx : gridNx,
        solidNy: this.fdtd ? this.fdtd.ny : gridNy,
      });
      this._interiorAirMaskVersion = this.geometryVersion;
    }

    const field = computeStandingWaveField(mode, this.room, {
      nx: gridNx,
      ny: gridNy,
      box: this.modalAnalysis.box,
      interiorMask: this._interiorAirMask,
    });
    field.cacheVersion = this.geometryVersion;
    this.activeModeField = field;
  }

  setShowModes(visible) {
    this.showModes = Boolean(visible);
    if (this.showModes && !this.selectedModeId && this.modalAnalysis && this.modalAnalysis.displayModes.length > 0) {
      this.selectedModeId = this.modalAnalysis.displayModes[0].id;
    }
    if (!this.showModes) {
      this.activeModeField = null;
    } else {
      this._rebuildActiveModeField();
    }
    this._syncModesUI();
    this._renderCharts();
  }

  /* ── M19: Spatial Audience Coverage Heatmap (RT60 / C80 / STI / SPL / EDT Grid Scan) ── */

  setShowCoverage(visible) {
    this.showCoverage = Boolean(visible);
    if (this.showCoverage) {
      this._recomputeCoverageScan();
    } else {
      this.coverageHover = null;
      this._syncCoverageUI();
    }
  }

  setCoverageMetric(metricId, autoEnable = false) {
    const valid = COVERAGE_METRIC_SPECS[metricId] ? metricId : COVERAGE_METRICS.C80;
    this.coverageMetric = valid;
    if (autoEnable && !this.showCoverage) {
      this.showCoverage = true;
      this._recomputeCoverageScan();
      return;
    }
    if (this.showCoverage && !this.coverageScan) {
      this._recomputeCoverageScan();
      return;
    }
    this._syncCoverageUI();
  }

  _ensureCoverageFineMasks() {
    const fineNx = 192;
    const fineNy = 120;
    if (this._coverageFineMaskVersion === this.geometryVersion && this._coverageFineMask) {
      return;
    }
    const solidMask = this.fdtd && this.fdtd.solidMask ? this.fdtd.solidMask : null;
    const solidNx = this.fdtd ? this.fdtd.nx : 0;
    const solidNy = this.fdtd ? this.fdtd.ny : 0;
    this._coverageFineMask = buildInteriorAirMask(this.room, fineNx, fineNy, {
      solidMask,
      solidNx,
      solidNy,
    });
    const untreatedRoom = {
      ...this.room,
      walls: this.wallsUntreated,
    };
    const solidMaskU = this.fdtdUntreated && this.fdtdUntreated.solidMask ? this.fdtdUntreated.solidMask : null;
    const solidNxU = this.fdtdUntreated ? this.fdtdUntreated.nx : 0;
    const solidNyU = this.fdtdUntreated ? this.fdtdUntreated.ny : 0;
    this._coverageFineMaskUntreated = buildInteriorAirMask(untreatedRoom, fineNx, fineNy, {
      solidMask: solidMaskU,
      solidNx: solidNxU,
      solidNy: solidNyU,
    });
    this._coverageFineMaskVersion = this.geometryVersion;
  }

  _recomputeCoverageScan() {
    if (!this.room || !this.acoustics) return;
    this._ensureCoverageFineMasks();
    this._coverageVersion++;

    const solidMask = this.fdtd && this.fdtd.solidMask ? this.fdtd.solidMask : null;
    const solidNx = this.fdtd ? this.fdtd.nx : 0;
    const solidNy = this.fdtd ? this.fdtd.ny : 0;

    this.coverageScan = computeAudienceCoverageScan(this.room, this.acoustics, {
      sources: this.sources,
      sourceElevationDeg: this.sourceElevationDeg,
      solidMask,
      solidNx,
      solidNy,
      version: this._coverageVersion,
    });

    if (this.splitCompare && this.acousticsUntreated) {
      const untreatedRoom = {
        ...this.room,
        walls: this.wallsUntreated,
        floorMaterial: this.room.untreatedFloorMaterial || 'concrete',
        ceilingMaterial: this.room.untreatedCeilingMaterial || 'concrete',
      };
      const solidMaskU = this.fdtdUntreated && this.fdtdUntreated.solidMask ? this.fdtdUntreated.solidMask : null;
      const solidNxU = this.fdtdUntreated ? this.fdtdUntreated.nx : 0;
      const solidNyU = this.fdtdUntreated ? this.fdtdUntreated.ny : 0;
      this.coverageScanUntreated = computeAudienceCoverageScan(untreatedRoom, this.acousticsUntreated, {
        sources: this.sources,
        sourceElevationDeg: this.sourceElevationDeg,
        solidMask: solidMaskU,
        solidNx: solidNxU,
        solidNy: solidNyU,
        version: this._coverageVersion,
      });
    } else {
      this.coverageScanUntreated = null;
    }

    this._syncCoverageUI();
  }

  _syncCoverageUI() {
    const block = document.getElementById('coverage-block');
    const toggleBtn = document.getElementById('toggle-coverage');
    const gradeBadge = document.getElementById('coverage-grade-badge');
    const kpiWrap = document.getElementById('coverage-kpi-wrap');

    if (block) block.classList.toggle('is-active', this.showCoverage);
    if (toggleBtn) {
      toggleBtn.classList.toggle('active-teal', this.showCoverage);
      toggleBtn.classList.toggle('active', false);
    }

    document.querySelectorAll('[data-covmetric]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.covmetric === this.coverageMetric);
    });

    if (!this.showCoverage || !this.coverageScan) {
      if (gradeBadge) {
        gradeBadge.textContent = 'OFF';
        gradeBadge.className = 'coverage-grade-badge is-off';
      }
      if (kpiWrap) kpiWrap.style.display = 'none';
      return;
    }

    const scan = this.coverageScan;
    const sum = scan.summary;
    const spec = COVERAGE_METRIC_SPECS[this.coverageMetric] || COVERAGE_METRIC_SPECS.c80;

    if (gradeBadge) {
      gradeBadge.textContent = `GRADE ${sum.grade}`;
      const cls =
        sum.grade === 'A+' || sum.grade === 'A'
          ? 'is-a'
          : sum.grade === 'B'
            ? 'is-b'
            : sum.grade === 'C'
              ? 'is-c'
              : 'is-d';
      gradeBadge.className = `coverage-grade-badge ${cls}`;
    }

    if (kpiWrap) kpiWrap.style.display = 'flex';

    const splEl = document.getElementById('cov-kpi-spl');
    const stiEl = document.getElementById('cov-kpi-sti');
    const c80El = document.getElementById('cov-kpi-c80');
    if (splEl) splEl.textContent = `${Math.round(sum.pctWithin3dB)}%`;
    if (stiEl) stiEl.textContent = `${Math.round(sum.pctGoodSti)}%`;
    if (c80El) c80El.textContent = `${Math.round(sum.pctGoodC80)}%`;

    const barEl = document.getElementById('cov-scale-bar');
    if (barEl) {
      const gradStops = spec.stops
        .map(([t, r, g, b]) => `rgb(${r},${g},${b}) ${Math.round(t * 100)}%`)
        .join(', ');
      barEl.style.background = `linear-gradient(90deg, ${gradStops})`;
    }
    const tickMin = document.getElementById('cov-tick-min');
    const tickMid = document.getElementById('cov-tick-mid');
    const tickMax = document.getElementById('cov-tick-max');
    if (tickMin) tickMin.textContent = spec.tickLabels[0];
    if (tickMid) tickMid.textContent = spec.tickLabels[1];
    if (tickMax) tickMax.textContent = spec.tickLabels[2];

    const bestEl = document.getElementById('cov-best-seat');
    const countEl = document.getElementById('cov-seat-count');
    if (bestEl && scan.bestSeat) {
      const bs = scan.bestSeat;
      bestEl.textContent = `★ Best (${bs.x.toFixed(1)}, ${bs.y.toFixed(1)}m) · STI ${bs.sti.toFixed(2)}`;
    }
    if (countEl) {
      countEl.textContent = `${scan.validSeatCount} seats`;
    }
  }

  selectEigenmode(modeId, toggleIfActive = true) {
    if (!this.modalAnalysis) return;
    if (toggleIfActive && this.showModes && this.selectedModeId === modeId) {
      this.setShowModes(false);
      return;
    }
    this.selectedModeId = modeId;
    this.showModes = true;
    this._rebuildActiveModeField();
    this._syncModesUI();
    this._renderCharts();
  }

  exciteEigenmode(modeId = null) {
    if (!this.modalAnalysis) return;
    const targetId = modeId || this.selectedModeId || (this.modalAnalysis.displayModes[0] && this.modalAnalysis.displayModes[0].id);
    if (!targetId) return;

    const mode =
      this.modalAnalysis.displayModes.find((m) => m.id === targetId) ||
      this.modalAnalysis.allModes.find((m) => m.id === targetId);
    if (!mode) return;

    this.selectedModeId = mode.id;
    this.showModes = true;
    this._rebuildActiveModeField();

    // Switch to Single-Band mode if currently in Tri-Band RGB so pure standing-wave resonance shines clearly
    if (this.dispersionMode === 'triband') {
      this.dispersionMode = 'single';
      this.bandView = 'rgb';
      this._initSolverBackend(this.engineMode, 'single');
      this._syncGeometryToFDTD(true);
      this._syncEngineUI();
      this._syncDispersionUI();
    }

    const targetFreq = Math.max(12, Math.min(620, Number(mode.frequency.toFixed(1))));
    this.waveType = 'sine';
    this.toneFreq = targetFreq;
    this.modeExciting = true;
    if (this.sources.length === 1 && this.sources[0]) {
      this.sources[0].frequency = targetFreq;
    }

    document.querySelectorAll('[data-wavetype]').forEach((b) =>
      b.classList.toggle('active', b.dataset.wavetype === 'sine')
    );
    const freqSlider = document.getElementById('freq-slider');
    const freqVal = document.getElementById('freq-val');
    if (freqSlider) freqSlider.value = String(Math.max(20, Math.min(620, Math.round(targetFreq))));
    if (freqVal) freqVal.textContent = `${targetFreq.toFixed(1)} Hz`;

    this.fdtd.resetFields();
    this.fdtdUntreated.resetFields();
    this._emitEnsembleWave(2.35, 'sine');
    const warmSteps = Math.round(95 * (this.fdtd.nx / 240));
    this.fdtd.step(warmSteps);
    if (this.splitCompare) this.fdtdUntreated.step(warmSteps);

    this._syncModesUI();
    this._renderCharts();
  }

  _syncModesUI() {
    const toggleBtn = document.getElementById('toggle-modes');
    if (toggleBtn) {
      toggleBtn.classList.toggle('active', this.showModes);
    }

    document.querySelectorAll('[data-modefilter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.modefilter === this.modeFilter);
    });

    if (!this.modalAnalysis) return;

    const { box, schroederFreq, bonello, seatResponse, displayModes } = this.modalAnalysis;

    const badge = document.getElementById('bonello-badge');
    if (badge) {
      badge.textContent = bonello.passed ? 'BONELLO PASS' : 'BONELLO WARN';
      badge.classList.toggle('is-pass', bonello.passed);
      badge.classList.toggle('is-warn', !bonello.passed);
      badge.title = bonello.violations.length > 0 ? bonello.violations.join(' · ') : bonello.summary;
    }

    const fsEl = document.getElementById('val-schroeder');
    if (fsEl) {
      fsEl.textContent = `${schroederFreq.toFixed(1)} Hz`;
    }

    const boxEl = document.getElementById('val-mode-box');
    if (boxEl) {
      boxEl.textContent = `BOX ${box.Lx.toFixed(1)}×${box.Ly.toFixed(1)}×${box.Lz.toFixed(1)}m`;
    }

    const seatEl = document.getElementById('val-seat-summary');
    if (seatEl && seatResponse) {
      seatEl.textContent = `${seatResponse.peakCount} Peaks · ${seatResponse.nullCount} Nulls`;
    }

    const sumEl = document.getElementById('bonello-summary');
    if (sumEl) {
      sumEl.textContent = bonello.summary;
      sumEl.title = bonello.violations.length > 0 ? bonello.violations.join(' · ') : bonello.summary;
    }

    const listEl = document.getElementById('modes-list');
    if (listEl) {
      const filtered =
        this.modeFilter === 'all'
          ? displayModes
          : displayModes.filter((m) => m.type === this.modeFilter);
      listEl.innerHTML = '';

      for (let i = 0; i < filtered.length; i++) {
        const m = filtered[i];
        const isSel = this.showModes && m.id === this.selectedModeId;
        const row = document.createElement('div');
        row.className = 'mode-row' + (isSel ? ' is-selected' : '');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', isSel ? 'true' : 'false');
        row.title = `Mode ${m.label} (${m.type}, ${m.axis}) · ${m.frequency.toFixed(1)} Hz · Listener Seat: ${m.seatCouplingDb.toFixed(1)} dB (${m.seatStatus.toUpperCase()})`;
        row.addEventListener('click', (evt) => {
          if (evt.target && evt.target.closest('button')) return;
          this.selectEigenmode(m.id, true);
        });

        const idxSpan = document.createElement('span');
        idxSpan.className = 'mode-idx-pill';
        idxSpan.textContent = m.label;
        row.appendChild(idxSpan);

        const freqSpan = document.createElement('span');
        freqSpan.className = 'mode-freq-val';
        freqSpan.textContent = `${m.frequency.toFixed(1)} Hz`;
        row.appendChild(freqSpan);

        const typeSpan = document.createElement('span');
        typeSpan.className = `mode-type-tag is-${m.type.toLowerCase()}`;
        typeSpan.textContent = m.typeCode;
        row.appendChild(typeSpan);

        const seatSpan = document.createElement('span');
        seatSpan.className = `mode-seat-tag is-${m.seatStatus}`;
        seatSpan.textContent = m.seatStatus === 'peak' ? 'PEAK' : m.seatStatus === 'null' ? 'NULL' : 'OK';
        row.appendChild(seatSpan);

        const exBtn = document.createElement('button');
        exBtn.className = 'mode-excite-mini';
        exBtn.textContent = '▶';
        exBtn.title = `Excite mode ${m.label} at ${m.frequency.toFixed(1)} Hz`;
        exBtn.setAttribute('aria-label', exBtn.title);
        exBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          this.exciteEigenmode(m.id);
        });
        row.appendChild(exBtn);

        listEl.appendChild(row);
      }
    }

    const activeBar = document.getElementById('mode-active-bar');
    const activeTitle = document.getElementById('mode-active-title');
    const activeSeat = document.getElementById('mode-active-seat');
    const activeMode = this.showModes ? this._getSelectedMode() : null;
    if (activeBar) {
      activeBar.style.display = activeMode ? 'flex' : 'none';
      if (activeMode) {
        if (activeTitle) {
          activeTitle.textContent = `${activeMode.label} · ${activeMode.frequency.toFixed(1)} Hz · ${activeMode.type}`;
        }
        if (activeSeat) {
          const seatWord = activeMode.seatStatus === 'peak' ? 'PEAK' : activeMode.seatStatus === 'null' ? 'NULL' : 'OK';
          activeSeat.textContent = `Seat ${seatWord} (${activeMode.seatCouplingDb.toFixed(0)} dB)`;
          activeSeat.style.color =
            activeMode.seatStatus === 'peak'
              ? '#fb7185'
              : activeMode.seatStatus === 'null'
                ? '#60a5fa'
                : '#2dd4bf';
        }
      }
    }
  }

  /* ── M16: Acoustic Treatment Auto-Optimizer (Target RT60 Solver) ────────── */

  setOptimizerProfile(profileId) {
    const profile = getTreatmentProfile(profileId);
    this.optProfileId = profile.id;
    this.optTargetRt60 = profile.targetRt60;
    this._syncOptimizerUI();
  }

  setOptimizerTargetRt60(rt60Sec) {
    const clamped = Math.max(0.25, Math.min(3.0, Math.round((Number(rt60Sec) || 0.55) * 20) / 20));
    this.optTargetRt60 = clamped;
    // Match a named built-in profile if slider lands directly on its target, else 'custom'
    let matched = 'custom';
    for (const id of ['studio', 'speech', 'chamber', 'symphony']) {
      if (Math.abs(TREATMENT_PROFILES[id].targetRt60 - clamped) < 1e-4) {
        matched = id;
        break;
      }
    }
    this.optProfileId = matched;
    this._syncOptimizerUI();
  }

  solveAcousticTreatment() {
    if (!this.room) return null;
    // Capture exact initial pre-optimization room snapshot on first solve so Revert & re-solves are 100% lossless
    if (!this.optSnapshot) {
      this.optSnapshot = captureRoomSnapshot(this.room);
    }
    this._pushWallUndo();

    const baselineRoom = {
      ...this.room,
      walls: this.optSnapshot.walls,
      ceilingMaterial: this.optSnapshot.ceilingMaterial,
      floorMaterial: this.optSnapshot.floorMaterial,
    };

    const result = optimizeRoomTreatment(baselineRoom, {
      profileId: this.optProfileId,
      targetRt60: this.optTargetRt60,
    });

    this.room.walls = result.optimizedWalls;
    this.room.ceilingMaterial = result.ceilingMaterial;
    this.room.floorMaterial = result.floorMaterial;
    this.optLastResult = result;
    this.optIsBare = false;

    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this._syncGeometryToFDTD(false);
    this._recomputeAcoustics(true);
    this._emitEnsembleWave(2.8, this.waveType === 'sine' ? 'sine' : 'ricker');
    this._syncOptimizerUI();
    return result;
  }

  revertAcousticTreatment() {
    if (!this.room) return;
    this._pushWallUndo();

    if (this.optSnapshot) {
      restoreRoomSnapshot(this.room, this.optSnapshot);
      this.optSnapshot = null;
      this.optLastResult = null;
      this.optIsBare = !this.room.walls.some((w) => w.isTreatment);
    } else {
      const bare = stripRoomToUntreated(this.room);
      this.room.walls = bare.walls;
      this.room.ceilingMaterial = bare.ceilingMaterial;
      this.room.floorMaterial = bare.floorMaterial;
      this.optLastResult = null;
      this.optIsBare = true;
    }

    this.hoveredWallId = null;
    this.hoveredGroupId = null;
    this._syncGeometryToFDTD(false);
    this._recomputeAcoustics(true);
    this._emitEnsembleWave(2.8, this.waveType === 'sine' ? 'sine' : 'ricker');
    this._syncOptimizerUI();
  }

  _syncOptimizerUI() {
    const profile = getTreatmentProfile(this.optProfileId);
    const slider = document.getElementById('opt-target-slider');
    const valEl = document.getElementById('opt-target-val');
    const badge = document.getElementById('opt-status-badge');
    const revertBtn = document.getElementById('btn-opt-revert');
    const resultCard = document.getElementById('opt-result-card');

    document.querySelectorAll('[data-optprofile]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.optprofile === this.optProfileId);
    });

    if (slider) {
      const vStr = this.optTargetRt60.toFixed(2);
      if (slider.value !== vStr) slider.value = vStr;
    }
    if (valEl) {
      valEl.textContent = `${this.optTargetRt60.toFixed(2)} s · ${profile.shortName}`;
    }

    const hasTreatment = Boolean(this.room && this.room.walls && this.room.walls.some((w) => w.isTreatment));
    if (revertBtn) {
      revertBtn.disabled = !this.optSnapshot && !hasTreatment;
      revertBtn.textContent = this.optSnapshot ? 'Revert Original' : 'Revert Untreated';
    }

    if (badge) {
      badge.classList.remove('is-solved', 'is-bare');
      if (this.optLastResult) {
        badge.textContent = this.optLastResult.converged ? 'CONVERGED' : 'OPTIMIZED';
        badge.classList.add('is-solved');
      } else if (this.optIsBare || !hasTreatment) {
        badge.textContent = 'UNTREATED';
        badge.classList.add('is-bare');
      } else {
        badge.textContent = 'READY';
      }
    }

    if (resultCard) {
      if (this.optLastResult) {
        const res = this.optLastResult;
        resultCard.style.display = 'flex';
        const elRt = document.getElementById('opt-delta-rt60');
        const elSti = document.getElementById('opt-delta-sti');
        const elC80 = document.getElementById('opt-delta-c80');
        const elAreaCost = document.getElementById('opt-area-cost');
        const elMix = document.getElementById('opt-mix-summary');

        if (elRt) {
          elRt.textContent = `${res.before.rt60Eyring.toFixed(2)}→${res.after.rt60Eyring.toFixed(2)}s`;
          elRt.title = `RT60 Eyring: ${res.before.rt60Eyring.toFixed(2)}s → ${res.after.rt60Eyring.toFixed(2)}s (Target ${res.targetRt60.toFixed(2)}s, -${res.errorReductionPct.toFixed(0)}% error)`;
        }
        if (elSti) {
          elSti.textContent = `${res.before.sti.toFixed(2)}→${res.after.sti.toFixed(2)}`;
          elSti.title = `Speech Transmission Index (STI): ${res.before.sti.toFixed(2)} → ${res.after.sti.toFixed(2)}`;
        }
        if (elC80) {
          const bC = `${res.before.clarityC80 >= 0 ? '+' : ''}${res.before.clarityC80.toFixed(0)}`;
          const aC = `${res.after.clarityC80 >= 0 ? '+' : ''}${res.after.clarityC80.toFixed(0)}`;
          elC80.textContent = `${bC}→${aC}dB`;
          elC80.title = `Clarity C80: ${res.before.clarityC80.toFixed(1)} dB → ${res.after.clarityC80.toFixed(1)} dB`;
        }
        if (elAreaCost) {
          const costFmt = res.totalCostUsd >= 1000
            ? `$${(res.totalCostUsd / 1000).toFixed(1)}k`
            : `$${Math.round(res.totalCostUsd)}`;
          elAreaCost.textContent = `${Math.round(res.totalAreaSqm)} m² · ${costFmt}`;
          elAreaCost.title = `Estimated treatment area: ${res.totalAreaSqm.toFixed(1)} m² · Installed budget: $${Math.round(res.totalCostUsd).toLocaleString()}`;
        }
        if (elMix) {
          elMix.textContent = res.mixSummary;
          elMix.title = `${res.profileName} · ${res.mixSummary} (${res.cornersDetected} corners, ${res.flutterPairsDetected} flutter pairs)`;
        }
      } else {
        resultCard.style.display = 'none';
      }
    }
  }

  setHrtfMode(mode) {
    const desired = mode === 'simple' ? 'simple' : 'kemar';
    if (desired === this.hrtfMode) {
      this._syncHrtfUI();
      return;
    }
    this.hrtfMode = desired;
    this._recomputeAcoustics(true);
    this._syncHrtfUI();
  }

  setSourceElevation(deg) {
    const clamped = Math.max(-30, Math.min(60, Math.round(Number(deg) || 0)));
    this.sourceElevationDeg = clamped;
    const sel = this.getSelectedSource();
    if (sel) {
      sel.elevationDeg = clamped;
    }
    this._recomputeAcoustics(true);
    this._syncHrtfUI();
    this._syncEnsembleUI();
  }

  _syncHrtfUI() {
    const isKemar = this.hrtfMode === 'kemar';
    const kemarBtn = document.getElementById('hrtf-mode-kemar');
    const simpleBtn = document.getElementById('hrtf-mode-simple');
    const badge = document.getElementById('hrtf-badge');
    const elevSlider = document.getElementById('elev-slider');
    const elevVal = document.getElementById('elev-val');
    const readout = document.getElementById('hrtf-readout-angles');

    if (kemarBtn) kemarBtn.classList.toggle('active', isKemar);
    if (simpleBtn) simpleBtn.classList.toggle('active-amber', !isKemar);
    if (badge) {
      badge.textContent = isKemar ? 'KEMAR 3D' : 'ITD / ILD';
      badge.classList.toggle('is-kemar', isKemar);
    }
    if (elevSlider && Number(elevSlider.value) !== this.sourceElevationDeg) {
      elevSlider.value = String(this.sourceElevationDeg);
    }

    const hrtf = this.irData && this.irData.directHrtf;
    const elSign = this.sourceElevationDeg > 0 ? '+' : '';
    const sel = this.getSelectedSource();
    const srcTag = this.sources.length > 1 && sel ? `${sel.badge} ` : '';
    if (elevVal) {
      if (isKemar && hrtf && hrtf.n1Hz) {
        elevVal.textContent = `${srcTag}${elSign}${this.sourceElevationDeg}° · N1 ${(hrtf.n1Hz / 1000).toFixed(1)}k`;
      } else {
        elevVal.textContent = `${srcTag}${elSign}${this.sourceElevationDeg}°`;
      }
    }
    if (readout && hrtf) {
      const azDeg = Math.round(hrtf.azimuthDeg || 0);
      const azSign = azDeg > 0 ? '+' : '';
      const itdMs = (hrtf.itdMs || 0).toFixed(2);
      readout.textContent = `${srcTag}AZ ${azSign}${azDeg}° · EL ${elSign}${this.sourceElevationDeg}° · ITD ${itdMs}ms`;
    }
  }

  _recomputeAcoustics(updateAudio = true) {
    this._syncSelectedSourceToRoom();
    const sel = this.getSelectedSource();
    const selectedId = sel ? sel.id : 'S1';

    // 1. Treated room acoustics + per-source KEMAR 3D raytracing & binaural IRs
    this.acoustics = computeRoomAcoustics(this.room);
    const treatedEns = traceAndSynthesizeEnsemble(this.room, this.sources, this.acoustics, {
      hrtfMode: this.hrtfMode,
      selectedSourceId: selectedId,
      cache: this._ensembleCache,
      geometryVersion: this.geometryVersion,
    });
    this.ensembleEntries = treatedEns.entries;
    this.rayResult = treatedEns.selected.rayResult;
    this.irData = treatedEns.selected.irData;

    // 2. Untreated room comparison (for Split A/B & A/B audio audition)
    const untreatedRoom = {
      ...this.room,
      walls: this.wallsUntreated,
      floorMaterial: this.room.untreatedFloorMaterial || 'concrete',
      ceilingMaterial: this.room.untreatedCeilingMaterial || 'concrete',
    };
    this.acousticsUntreated = computeRoomAcoustics(untreatedRoom, this.wallsUntreated);
    const untreatedEns = traceAndSynthesizeEnsemble(untreatedRoom, this.sources, this.acousticsUntreated, {
      hrtfMode: this.hrtfMode,
      selectedSourceId: selectedId,
      cache: this._ensembleCacheUntreated,
      geometryVersion: this.geometryVersion,
    });
    this.ensembleEntriesUntreated = untreatedEns.entries;
    this.rayResultUntreated = untreatedEns.selected.rayResult;
    this.irDataUntreated = untreatedEns.selected.irData;

    // 3. M15: Room Eigenmodes, Schroeder Crossover, Bonello Criterion & Listener Seat Response
    this.modalAnalysis = analyzeRoomEigenmodes(this.room, this.acoustics, {
      listener: this.room.listener,
    });
    if (this.showModes) {
      this._rebuildActiveModeField();
    } else {
      this.activeModeField = null;
    }

    // 4. M19: Spatial Audience Coverage Heatmap Grid Scan (only computed when enabled)
    if (this.showCoverage) {
      this._recomputeCoverageScan();
    } else {
      this.coverageScan = null;
      this.coverageScanUntreated = null;
      this.coverageHover = null;
      this._syncCoverageUI();
    }

    this._updateTelemetryDOM();
    this._syncHrtfUI();
    this._syncEnsembleInspector();
    this._syncModesUI();
    this._renderCharts();
    this._evaluateActiveChallenge();

    if (updateAudio) {
      this._syncBinauralIR();
    }
  }

  _syncBinauralIR() {
    const activeIR = this.activeAudioMode === 'untreated' ? this.irDataUntreated : this.irData;
    if (activeIR) {
      this.binaural.updateImpulseResponse(activeIR);
    }

    const activeEntries =
      this.activeAudioMode === 'untreated' ? this.ensembleEntriesUntreated : this.ensembleEntries;
    const irMap = new Map();
    for (let i = 0; i < activeEntries.length; i++) {
      irMap.set(activeEntries[i].id, activeEntries[i].irData);
    }
    this.binaural.updateEnsembleState(this.sources, irMap);
  }

  _syncAudioUI(playing) {
    const btn = document.getElementById('btn-audio');
    if (!btn) return;
    btn.classList.toggle('active-audio', playing);
    const label = btn.querySelector('.audio-label');
    if (label) {
      if (this.binaural.micActive) label.textContent = 'Mic Live';
      else if (playing && this.binaural.inputMode === 'custom') label.textContent = 'Custom Live';
      else if (playing && this.sources.length > 1) {
        const activeCount = this.sources.filter((s) => !s.muted && (s.gain ?? 1) > 0).length;
        label.textContent = `Ensemble (${activeCount})`;
      } else {
        label.textContent = playing ? 'Binaural Live' : 'Listen Binaural';
      }
    }
  }

  _setAudioInputStatus(message, isInfo = false) {
    const el = document.getElementById('audio-input-status');
    if (!el) return;
    if (!message) {
      el.style.display = 'none';
      el.textContent = '';
      el.classList.remove('is-info');
      return;
    }
    el.textContent = message;
    el.classList.toggle('is-info', Boolean(isInfo));
    el.style.display = 'block';
  }

  _syncAudioInputUI() {
    const micBtn = document.getElementById('btn-live-mic');
    const micLbl = document.getElementById('mic-btn-label');
    const loadBtn = document.getElementById('btn-load-audio');
    const customCard = document.getElementById('custom-audio-card');
    const customName = document.getElementById('custom-audio-name');
    const customMeta = document.getElementById('custom-audio-meta');
    const micGuardBox = document.getElementById('mic-guard-box');
    const micMuteBtn = document.getElementById('btn-mic-mute');
    const micFdtdPill = document.getElementById('mic-fdtd-pill');

    const micActive = Boolean(this.binaural.micActive);
    const track = this.binaural.customTrack;

    if (micBtn) micBtn.classList.toggle('active-mic', micActive);
    if (micLbl) micLbl.textContent = micActive ? 'Stop Mic' : 'Live Mic';
    if (loadBtn) loadBtn.classList.toggle('active', Boolean(track && this.binaural.inputMode === 'custom' && !micActive));

    if (customCard) {
      if (track) {
        customCard.style.display = 'block';
        if (customName) {
          customName.textContent = track.name;
          customName.title = `${track.name} (${track.numChannels}ch · ${Math.round(track.originalSampleRate)} Hz)`;
        }
        if (customMeta) {
          customMeta.textContent = `${track.formatLabel} · ${track.durationSec.toFixed(1)}s`;
        }
        if (this.sparklineCanvas && track.sparkline) {
          renderWaveformSparkline(this.sparklineCanvas, track.sparkline, {
            active: this.binaural.isPlaying && this.binaural.inputMode === 'custom',
          });
        }
      } else {
        customCard.style.display = 'none';
      }
    }

    if (micGuardBox) {
      micGuardBox.style.display = micActive ? 'flex' : 'none';
    }
    if (micFdtdPill) {
      micFdtdPill.style.display = micActive ? 'inline-block' : 'none';
    }
    if (micMuteBtn) {
      const muted = Boolean(this.binaural.micMonitorMuted);
      micMuteBtn.classList.toggle('active-amber', muted);
      micMuteBtn.classList.toggle('active-teal', !muted);
      micMuteBtn.textContent = muted ? 'Output Muted (Wavefield Only)' : 'Monitor: Headphones Live';
    }
  }

  _bindAudioDropEvents() {
    const stage = document.getElementById('stage-dropzone');
    const overlay = document.getElementById('drop-overlay');
    const binauralPanel = document.getElementById('binaural-panel');
    if (!stage) return;

    const hasFilePayload = (evt) => {
      const dt = evt.dataTransfer;
      if (!dt) return false;
      if (dt.types && Array.from(dt.types).includes('Files')) return true;
      return Boolean(dt.files && dt.files.length > 0);
    };

    const setDropHighlight = (visible) => {
      if (overlay) {
        overlay.classList.toggle('is-visible', visible);
        overlay.setAttribute('aria-hidden', visible ? 'false' : 'true');
      }
      if (binauralPanel) {
        binauralPanel.classList.toggle('is-dragover', visible);
      }
    };

    window.addEventListener('dragover', (e) => {
      if (hasFilePayload(e)) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      if (hasFilePayload(e)) e.preventDefault();
    });

    stage.addEventListener('dragenter', (e) => {
      if (!hasFilePayload(e)) return;
      e.preventDefault();
      this._dragDepth++;
      setDropHighlight(true);
    });

    stage.addEventListener('dragover', (e) => {
      if (!hasFilePayload(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setDropHighlight(true);
    });

    stage.addEventListener('dragleave', (e) => {
      if (!hasFilePayload(e)) return;
      this._dragDepth = Math.max(0, this._dragDepth - 1);
      if (this._dragDepth === 0) {
        setDropHighlight(false);
      }
    });

    stage.addEventListener('drop', async (e) => {
      if (!hasFilePayload(e)) return;
      e.preventDefault();
      this._dragDepth = 0;
      setDropHighlight(false);
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) {
        await this.loadCustomAudioFile(file);
      }
    });
  }

  async loadCustomAudioFile(file) {
    if (!file) return;
    this._setAudioInputStatus(`Loading ${file.name}…`, true);
    try {
      const buf = await file.arrayBuffer();
      const res = await this.binaural.loadCustomFile(buf, file.name, { autoPlay: true });
      if (!res.ok) {
        this._setAudioInputStatus(res.message || 'Could not decode dropped audio file.', false);
        this._syncAudioInputUI();
        return;
      }
      this._setAudioInputStatus('', true);
      this._syncBinauralIR();
      this._syncAudioUI(this.binaural.isPlaying);
      this._syncAudioInputUI();
      this._emitWaveAt(this.room.source.x, this.room.source.y, 2.8, 'ricker');
    } catch (_) {
      this._setAudioInputStatus(`Could not read "${file.name}". Please drop a valid WAV, MP3, OGG, FLAC, or M4A file.`, false);
      this._syncAudioInputUI();
    }
  }

  async toggleLiveMic() {
    const res = await this.binaural.toggleMicrophone();
    if (!res.ok) {
      this._setAudioInputStatus(res.message || 'Live microphone is unavailable.', false);
      this._syncAudioUI(this.binaural.isPlaying);
      this._syncAudioInputUI();
      return;
    }
    this._setAudioInputStatus('', true);
    this.inputEnvelope.reset();
    if (res.active) {
      this._syncBinauralIR();
    }
    this._syncAudioUI(this.binaural.isPlaying);
    this._syncAudioInputUI();
  }

  _updateInputMeterDOM(env) {
    const fill = document.getElementById('input-meter-fill');
    const peakEl = document.getElementById('input-meter-peak');
    const dbEl = document.getElementById('input-meter-db');
    const track = document.getElementById('input-meter-track');
    const fbBadge = document.getElementById('mic-feedback-badge');
    if (!fill || !dbEl) return;

    const rmsPct = env.rms > 1e-5 ? Math.max(0, Math.min(100, ((env.dbFs + 60) / 60) * 100)) : 0;
    const peakDb = env.peakHold > 1e-5 ? Math.max(-96, 20 * Math.log10(env.peakHold)) : -96;
    const peakPct = env.peakHold > 1e-5 ? Math.max(0, Math.min(100, ((peakDb + 60) / 60) * 100)) : 0;

    fill.style.width = `${rmsPct.toFixed(1)}%`;
    if (peakEl) {
      peakEl.style.left = `${Math.min(98.5, peakPct).toFixed(1)}%`;
      peakEl.style.opacity = peakPct > 1.5 ? '0.92' : '0';
    }
    dbEl.textContent = env.rms > 1e-4 ? `${env.dbFs.toFixed(1)} dB` : '-∞ dB';
    if (track) {
      track.setAttribute('aria-valuenow', String(Math.round(rmsPct)));
    }
    if (fbBadge) {
      fbBadge.style.display = this.binaural.micActive && env.feedbackWarning ? 'inline-block' : 'none';
    }
  }

  _updateTelemetryDOM() {
    if (!this.acoustics || !this.irData) return;

    const rt = this.acoustics.rt60Eyring;
    const rtSabine = this.acoustics.rt60Sabine;
    const c80 = this.irData.clarityC80;
    const edt = this.irData.edt;
    const sti = this.irData.sti;

    const elRt = document.getElementById('val-rt60');
    const elRtSub = document.getElementById('sub-rt60');
    const elC80 = document.getElementById('val-c80');
    const elC80Sub = document.getElementById('sub-c80');
    const elEdt = document.getElementById('val-edt');
    const elEdtSub = document.getElementById('sub-edt');
    const elSti = document.getElementById('val-sti');
    const elStiSub = document.getElementById('sub-sti');

    elRt.textContent = `${rt.toFixed(2)}s`;
    elC80.textContent = `${c80 >= 0 ? '+' : ''}${c80.toFixed(1)} dB`;
    elEdt.textContent = `${edt.toFixed(2)}s`;
    elSti.textContent = sti.toFixed(2);

    if (this.splitCompare && this.acousticsUntreated && this.irDataUntreated) {
      const uRt = this.acousticsUntreated.rt60Eyring;
      const uC80 = this.irDataUntreated.clarityC80;
      const uSti = this.irDataUntreated.sti;
      elRtSub.innerHTML = `Bare: <span class="delta-badge">${uRt.toFixed(2)}s</span>`;
      elC80Sub.innerHTML = `Bare: <span class="delta-badge">${uC80 >= 0 ? '+' : ''}${uC80.toFixed(1)} dB</span>`;
      elEdtSub.textContent = `Vol ${Math.round(this.acoustics.volume)} m³ · ${this.rayResult.visualPaths.length} rays`;
      elStiSub.innerHTML = `${stiRating(sti)} · Bare <span class="delta-badge">${uSti.toFixed(2)}</span>`;
    } else {
      elRtSub.textContent = `Sabine ${rtSabine.toFixed(2)}s`;
      elC80Sub.textContent = c80 > 3 ? 'Crisp Studio' : c80 > -1 ? 'Balanced Hall' : 'Lush Reverb';
      elEdtSub.textContent = `Vol ${Math.round(this.acoustics.volume)} m³ · ${this.rayResult.visualPaths.length} rays`;
      elStiSub.textContent = `${stiRating(sti)} Speech Clarity`;
    }
  }

  _renderCharts() {
    renderSchroederChart(
      this.schroederCanvas,
      this.irData,
      this.splitCompare ? this.irDataUntreated : null
    );
    renderSpectrumChart(
      this.spectrumCanvas,
      this.irData,
      this.acoustics,
      this.splitCompare ? this.acousticsUntreated : null
    );
    if (this.hrtfCanvas && this.irData && this.irData.directHrtf) {
      renderPinnaTransferChart(this.hrtfCanvas, this.irData.directHrtf);
    }
    if (this.sparklineCanvas && this.binaural.customTrack && this.binaural.customTrack.sparkline) {
      renderWaveformSparkline(this.sparklineCanvas, this.binaural.customTrack.sparkline, {
        active: this.binaural.isPlaying && this.binaural.inputMode === 'custom',
      });
    }
    if (this.bonelloCanvas && this.modalAnalysis) {
      renderBonelloChart(this.bonelloCanvas, this.modalAnalysis, this.showModes ? this._getSelectedMode() : null);
    }
  }

  _findClosestWall(wx, wy, maxDistMeters = 0.52) {
    let best = null;
    let bestD = maxDistMeters;
    for (const w of this.room.walls) {
      const d = distToSegment(wx, wy, w.x1, w.y1, w.x2, w.y2);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    return best;
  }

  _findSourceAtScreen(sx, sy, hitRadiusPx = 18) {
    if (!this.sources || this.sources.length === 0) return null;
    // Prioritize selected source first so overlapping badges remain easy to grab
    const sel = this.getSelectedSource();
    if (sel) {
      const sp = this.renderer.worldToScreen(sel.x, sel.y);
      if (Math.hypot(sx - sp.x, sy - sp.y) < hitRadiusPx) return sel;
    }
    let best = null;
    let bestD = hitRadiusPx;
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const s = this.sources[i];
      const sp = this.renderer.worldToScreen(s.x, s.y);
      const d = Math.hypot(sx - sp.x, sy - sp.y);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  _bindCanvasEvents() {
    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const w = this.renderer.screenToWorld(sx, sy);
      return { sx, sy, wx: w.x, wy: w.y };
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      const { sx, sy, wx, wy } = getPos(e);
      this.canvas.setPointerCapture(e.pointerId);

      // M18: 3D Iso orbit drag or 1st-Person POV Walkthrough look drag
      if (this.viewMode === VIEW_MODES.ISO_3D) {
        this.dragMode = 'orbit3d';
        this._orbitLastPtr = { x: sx, y: sy };
        this.canvas.style.cursor = 'grabbing';
        return;
      }
      if (this.viewMode === VIEW_MODES.POV_WALK) {
        this.dragMode = 'pov-look';
        this._orbitLastPtr = { x: sx, y: sy };
        this.canvas.style.cursor = 'grabbing';
        return;
      }

      // 1. Check Split A/B divider drag handle first
      if (this.splitCompare) {
        const splitScreenX = this.renderer.view.offsetX + this.splitRatio * WORLD_WIDTH * this.renderer.view.scale;
        if (Math.abs(sx - splitScreenX) < 18) {
          this.dragMode = 'split';
          return;
        }
      }

      // 2. Check Source(s) / Listener / Rotation knob dragging (available in interact mode)
      if (this.tool === 'interact') {
        const lisScreen = this.renderer.worldToScreen(this.room.listener.x, this.room.listener.y);
        const rotKnobX = lisScreen.x + Math.cos(this.room.listener.angle || 0) * 25;
        const rotKnobY = lisScreen.y + Math.sin(this.room.listener.angle || 0) * 25;

        if (Math.hypot(sx - rotKnobX, sy - rotKnobY) < 13) {
          this.dragMode = 'listener-rot';
          return;
        }

        const hitSrc = this._findSourceAtScreen(sx, sy, 18);
        if (hitSrc) {
          this.dragMode = 'source';
          this.dragSourceId = hitSrc.id;
          if (hitSrc.id !== this.selectedSourceId) {
            this.selectEnsembleSource(hitSrc.id);
          }
          return;
        }

        if (Math.hypot(sx - lisScreen.x, sy - lisScreen.y) < 18) {
          this.dragMode = 'listener';
          return;
        }

        // Clicking empty chamber space emits a crisp acoustic wave right at pointer!
        if (wx > 0.4 && wx < WORLD_WIDTH - 0.4 && wy > 0.4 && wy < WORLD_HEIGHT - 0.4) {
          this._emitWaveAt(wx, wy, 2.9, 'ricker');
        }
        return;
      }

      if (this.tool === 'pulse') {
        if (wx > 0.4 && wx < WORLD_WIDTH - 0.4 && wy > 0.4 && wy < WORLD_HEIGHT - 0.4) {
          this._emitWaveAt(wx, wy, 3.0, this.waveType === 'sine' ? 'ricker' : this.waveType);
        }
        return;
      }

      if (this.tool === 'draw' || this.tool === 'qrd' || this.tool === 'arc') {
        let sxW = Math.max(0.5, Math.min(WORLD_WIDTH - 0.5, wx));
        let syW = Math.max(0.5, Math.min(WORLD_HEIGHT - 0.5, wy));
        if (!e.altKey) {
          const snap = snapToRoomVertex(sxW, syW, this.room.walls, 0.45);
          if (snap.snapped) {
            sxW = snap.x;
            syW = snap.y;
          }
          this.snapVertex = snap.snapped ? snap : null;
        }
        this.dragMode = this.tool;
        this.drawDraft = {
          kind: this.tool,
          x1: sxW,
          y1: syW,
          x2: sxW,
          y2: syW,
          qrdOrder: this.qrdOrder,
          qrdFreqHz: this.qrdFreqHz,
          flipNormal: this.qrdFlipNormal,
          arcMode: this.arcMode,
          curveType: this.arcCurveType,
          bulge: this.arcBulge,
        };
        return;
      }

      if (this.tool === 'brush') {
        const wall = this._findClosestWall(wx, wy);
        if (wall) {
          this._pushWallUndo();
          const newMat = this.selectedMaterial;
          const newUntreated = UNTREATED_FALLBACK[newMat] || 'concrete';
          const targets = wall.groupId
            ? this.room.walls.filter((w) => w.groupId === wall.groupId)
            : [wall];
          for (const tw of targets) {
            tw.material = newMat;
            tw.untreatedMaterial = newUntreated;
            if (tw.primitiveType === 'qrd' && tw.qrd) {
              const updatedSpec = computeQRDSequence(tw.qrd.N, tw.qrd.designFreqHz, { material: newMat });
              tw.qrd.bandScattering = new Float32Array(updatedSpec.bandScattering);
              tw.qrd.inBandScattering = updatedSpec.inBandScattering;
            }
          }
          this._syncGeometryToFDTD(false);
          this._recomputeAcoustics(true);
        }
        return;
      }

      if (this.tool === 'erase') {
        const wall = this._findClosestWall(wx, wy);
        if (wall) {
          const remaining = wall.groupId
            ? this.room.walls.filter((w) => w.groupId !== wall.groupId)
            : this.room.walls.filter((w) => w.id !== wall.id);
          const structuralLeft = remaining.filter((w) => !w.rayIgnore).length;
          if (structuralLeft >= 3) {
            this._pushWallUndo();
            this.room.walls = remaining;
            this.hoveredWallId = null;
            this.hoveredGroupId = null;
            this._syncGeometryToFDTD(false);
            this._recomputeAcoustics(true);
          }
        }
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const { sx, sy, wx, wy } = getPos(e);

      // M18: 3D Iso camera orbit & POV Walkthrough live head rotation/pitch
      if (this.dragMode === 'orbit3d' && this._orbitLastPtr) {
        const dx = sx - this._orbitLastPtr.x;
        const dy = sy - this._orbitLastPtr.y;
        orbitCamera3D(this.camera3D, dx * 0.0085, dy * 0.0068);
        this._orbitLastPtr = { x: sx, y: sy };
        return;
      }
      if (this.dragMode === 'pov-look' && this._orbitLastPtr) {
        const dx = sx - this._orbitLastPtr.x;
        const dy = sy - this._orbitLastPtr.y;
        this.room.listener.angle = (this.room.listener.angle || 0) + dx * 0.0062;
        const nextPitch = Math.max(-0.82, Math.min(0.92, (this.camera3D.povPitch ?? 0.05) - dy * 0.0052));
        updatePovCameraFromListener(this.camera3D, this.room, { pitch: nextPitch });
        this._povAcousticsDirty = true;
        this._orbitLastPtr = { x: sx, y: sy };
        return;
      }
      if (this.viewMode === VIEW_MODES.ISO_3D || this.viewMode === VIEW_MODES.POV_WALK) {
        this.canvas.style.cursor = 'grab';
        return;
      }

      if (this.dragMode === 'split') {
        const ratio = (sx - this.renderer.view.offsetX) / (WORLD_WIDTH * this.renderer.view.scale);
        this.splitRatio = Math.max(0.12, Math.min(0.88, ratio));
        return;
      }

      if (this.dragMode === 'source') {
        const target =
          this.sources.find((s) => s.id === this.dragSourceId) || this.getSelectedSource();
        const nx = Math.max(1.0, Math.min(WORLD_WIDTH - 1.0, wx));
        const ny = Math.max(1.0, Math.min(WORLD_HEIGHT - 1.0, wy));
        if (target) {
          target.x = nx;
          target.y = ny;
        }
        this._syncSelectedSourceToRoom();
        this.fdtd.clearEnergy();
        this.fdtdUntreated.clearEnergy();
        this._recomputeAcoustics(true);
        if (this.waveType === 'sine') {
          this._retriggerSineSources();
        }
        return;
      }

      if (this.dragMode === 'listener') {
        this.room.listener.x = Math.max(1.0, Math.min(WORLD_WIDTH - 1.0, wx));
        this.room.listener.y = Math.max(1.0, Math.min(WORLD_HEIGHT - 1.0, wy));
        this._recomputeAcoustics(true);
        return;
      }

      if (this.dragMode === 'listener-rot') {
        this.room.listener.angle = Math.atan2(wy - this.room.listener.y, wx - this.room.listener.x);
        this._recomputeAcoustics(true);
        return;
      }

      if ((this.dragMode === 'draw' || this.dragMode === 'qrd' || this.dragMode === 'arc') && this.drawDraft) {
        let tx = Math.max(0.5, Math.min(WORLD_WIDTH - 0.5, wx));
        let ty = Math.max(0.5, Math.min(WORLD_HEIGHT - 0.5, wy));
        // Shift snaps to 15-degree architectural angles; otherwise snap-to-vertex if near an endpoint
        if (e.shiftKey) {
          const dx = tx - this.drawDraft.x1;
          const dy = ty - this.drawDraft.y1;
          const len = Math.hypot(dx, dy);
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
          tx = this.drawDraft.x1 + Math.cos(ang) * len;
          ty = this.drawDraft.y1 + Math.sin(ang) * len;
          this.snapVertex = null;
        } else if (!e.altKey) {
          const snap = snapToRoomVertex(tx, ty, this.room.walls, 0.45);
          if (snap.snapped) {
            tx = snap.x;
            ty = snap.y;
          }
          this.snapVertex = snap.snapped ? snap : null;
        } else {
          this.snapVertex = null;
        }
        this.drawDraft.x2 = tx;
        this.drawDraft.y2 = ty;
        return;
      }

      // Hover feedback
      if (this.tool === 'brush' || this.tool === 'erase') {
        const wall = this._findClosestWall(wx, wy);
        this.hoveredWallId = wall ? wall.id : null;
        this.hoveredGroupId = wall && wall.groupId ? wall.groupId : null;
        this.snapVertex = null;
      } else if (this.tool === 'draw' || this.tool === 'qrd' || this.tool === 'arc') {
        this.hoveredWallId = null;
        this.hoveredGroupId = null;
        if (!e.altKey) {
          const snap = snapToRoomVertex(wx, wy, this.room.walls, 0.45);
          this.snapVertex = snap.snapped ? snap : null;
        } else {
          this.snapVertex = null;
        }
      } else {
        this.hoveredWallId = null;
        this.hoveredGroupId = null;
        this.snapVertex = null;
      }

      if (this.tool === 'interact') {
        const lisS = this.renderer.worldToScreen(this.room.listener.x, this.room.listener.y);
        const rotX = lisS.x + Math.cos(this.room.listener.angle || 0) * 25;
        const rotY = lisS.y + Math.sin(this.room.listener.angle || 0) * 25;

        if (this.splitCompare) {
          const splitX = this.renderer.view.offsetX + this.splitRatio * WORLD_WIDTH * this.renderer.view.scale;
          if (Math.abs(sx - splitX) < 16) {
            this.canvas.style.cursor = 'ew-resize';
            this.hoverTarget = 'split';
            this.hoverSourceId = null;
            return;
          }
        }
        const hitSrc = this._findSourceAtScreen(sx, sy, 18);
        if (Math.hypot(sx - rotX, sy - rotY) < 13) {
          this.canvas.style.cursor = 'grab';
          this.hoverTarget = 'listener-rot';
          this.hoverSourceId = null;
        } else if (hitSrc) {
          this.canvas.style.cursor = 'grab';
          this.hoverTarget = 'source';
          this.hoverSourceId = hitSrc.id;
        } else if (Math.hypot(sx - lisS.x, sy - lisS.y) < 18) {
          this.canvas.style.cursor = 'grab';
          this.hoverTarget = 'listener';
          this.hoverSourceId = null;
        } else {
          this.canvas.style.cursor = 'crosshair';
          this.hoverTarget = null;
          this.hoverSourceId = null;
        }
      }

      // M19: Live bilinear Audience Coverage hover readout (supports Split A/B left/right side!)
      if (this.showCoverage && this.coverageScan && !this.dragMode) {
        const useUntreated =
          this.splitCompare &&
          this.coverageScanUntreated &&
          wx < this.splitRatio * WORLD_WIDTH;
        const activeScan = useUntreated ? this.coverageScanUntreated : this.coverageScan;
        this.coverageHover = sampleCoverageAt(activeScan, wx, wy);
      } else {
        this.coverageHover = null;
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.coverageHover = null;
    });

    const finishDrag = () => {
      if ((this.dragMode === 'draw' || this.dragMode === 'qrd' || this.dragMode === 'arc') && this.drawDraft) {
        const len = Math.hypot(this.drawDraft.x2 - this.drawDraft.x1, this.drawDraft.y2 - this.drawDraft.y1);
        if (len >= 0.35) {
          if (this.dragMode === 'qrd') {
            const qrd = generateQRDDiffuser(
              this.drawDraft.x1,
              this.drawDraft.y1,
              this.drawDraft.x2,
              this.drawDraft.y2,
              {
                N: this.drawDraft.qrdOrder || this.qrdOrder,
                designFreqHz: this.drawDraft.qrdFreqHz || this.qrdFreqHz,
                flipNormal: Boolean(this.drawDraft.flipNormal),
                material: this.selectedMaterial,
                isTreatment: true,
              }
            );
            if (qrd && qrd.walls.length > 0) {
              this._pushWallUndo();
              this.room.walls.push(...qrd.walls);
              this._syncGeometryToFDTD(false);
              this._recomputeAcoustics(true);
              this._emitEnsembleWave(2.8, this.waveType === 'sine' ? 'sine' : 'ricker');
            }
          } else if (this.dragMode === 'arc') {
            const arc = generateCurvedArc(
              this.drawDraft.x1,
              this.drawDraft.y1,
              this.drawDraft.x2,
              this.drawDraft.y2,
              {
                arcMode: this.drawDraft.arcMode || this.arcMode,
                curveType: this.drawDraft.curveType || this.arcCurveType,
                bulge: this.drawDraft.bulge ?? this.arcBulge,
                material: this.selectedMaterial,
              }
            );
            if (arc && arc.walls.length > 0) {
              this._pushWallUndo();
              this.room.walls.push(...arc.walls);
              this._syncGeometryToFDTD(false);
              this._recomputeAcoustics(true);
              this._emitEnsembleWave(2.8, this.waveType === 'sine' ? 'sine' : 'ricker');
            }
          } else {
            const isTreat = ['foam', 'velvet', 'basstrap'].includes(this.selectedMaterial);
            this._pushWallUndo();
            this.room.walls.push({
              id: `custom_${this.customWallCounter++}`,
              x1: this.drawDraft.x1,
              y1: this.drawDraft.y1,
              x2: this.drawDraft.x2,
              y2: this.drawDraft.y2,
              material: this.selectedMaterial,
              untreatedMaterial: UNTREATED_FALLBACK[this.selectedMaterial] || 'concrete',
              isTreatment: isTreat,
              thickness: 0.24,
            });
            this._syncGeometryToFDTD(false);
            this._recomputeAcoustics(true);
          }
        }
        this.drawDraft = null;
        this.snapVertex = null;
      }
      if (this.dragMode === 'orbit3d' || this.dragMode === 'pov-look') {
        this._orbitLastPtr = null;
        this.canvas.style.cursor = 'grab';
        if (this._povAcousticsDirty) {
          this._povAcousticsDirty = false;
          this._recomputeAcoustics(true);
        }
      }
      this.dragMode = null;
      this.dragSourceId = null;
    };

    this.canvas.addEventListener('pointerup', finishDrag);
    this.canvas.addEventListener('pointercancel', finishDrag);

    // M18: Smooth scroll-wheel zoom in 3D Iso & FOV adjust in POV Walk
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.viewMode !== VIEW_MODES.ISO_3D && this.viewMode !== VIEW_MODES.POV_WALK) return;
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.08 : 0.925;
        zoomCamera3D(this.camera3D, factor);
      },
      { passive: false }
    );

    // Double-click resets 3D orbit or POV pitch to architectural framing
    this.canvas.addEventListener('dblclick', () => {
      if (this.viewMode === VIEW_MODES.ISO_3D || this.viewMode === VIEW_MODES.POV_WALK) {
        this.resetCamera3D();
      }
    });
  }

  _startLoop() {
    this.lastFrameTime = performance.now();
    const tick = (now) => {
      const dt = Math.max(0, Math.min(0.05, (now - this.lastFrameTime) / 1000));
      this.lastFrameTime = now;
      this.animTime += dt;

      // M18: Smooth 1st-Person POV Walkthrough keyboard movement & throttled live binaural sync
      if (this.viewMode === VIEW_MODES.POV_WALK) {
        if (this._povKeys.size > 0) {
          const walkSpeed = 4.2 * dt;
          const turnSpeed = 1.85 * dt;
          let yaw = this.room.listener.angle || 0;
          if (this._povKeys.has('arrowleft')) yaw -= turnSpeed;
          if (this._povKeys.has('arrowright')) yaw += turnSpeed;

          let moveFwd = 0;
          let moveStrafe = 0;
          if (this._povKeys.has('w') || this._povKeys.has('arrowup')) moveFwd += 1;
          if (this._povKeys.has('s') || this._povKeys.has('arrowdown')) moveFwd -= 1;
          if (this._povKeys.has('d')) moveStrafe += 1;
          if (this._povKeys.has('a')) moveStrafe -= 1;

          this.room.listener.angle = yaw;
          if (moveFwd !== 0 || moveStrafe !== 0) {
            const cosY = Math.cos(yaw);
            const sinY = Math.sin(yaw);
            const rightX = -sinY;
            const rightY = cosY;
            const candX = this.room.listener.x + (cosY * moveFwd + rightX * moveStrafe) * walkSpeed;
            const candY = this.room.listener.y + (sinY * moveFwd + rightY * moveStrafe) * walkSpeed;
            const clamped = clampSourceToRoom(candX, candY, this.room, 0.55);
            this.room.listener.x = clamped.x;
            this.room.listener.y = clamped.y;
          }
          updatePovCameraFromListener(this.camera3D, this.room);
          this._povAcousticsDirty = true;
        }
        if (this._povAcousticsDirty && now - this._povLastAcousticsMs >= 55) {
          this._povLastAcousticsMs = now;
          this._povAcousticsDirty = false;
          this._recomputeAcoustics(true);
        }
      }

      // M12: Live Input RMS/Peak Envelope Detector + Voice -> FDTD Wave Injection
      const inputMeter = this.binaural.getInputMeter();
      const inputEnv = this.inputEnvelope.update(inputMeter.rms, inputMeter.peak, dt, {
        monitorMuted: this.binaural.micMonitorMuted,
      });

      if (this.binaural.micActive) {
        if (inputEnv.shouldEmit && inputEnv.amplitude > 0) {
          this._emitWaveAt(this.room.source.x, this.room.source.y, inputEnv.amplitude, 'ricker');
        }
      } else if (this.autoPulse) {
        // Periodic auto-pulse keeps all active ensemble sources vividly interfering in real time
        if (this.waveType === 'sine') {
          if (this.fdtd.sources.length === 0) {
            this._emitEnsembleWave(2.2, 'sine');
          }
        } else {
          this.pulseTimer += dt;
          if (this.pulseTimer >= 1.45) {
            this.pulseTimer = 0;
            this._emitEnsembleWave(2.9, this.waveType);
          }
        }
      }

      // Advance FDTD solver(s)
      this.fdtd.step(this.stepsPerFrame);
      if (this.splitCompare) {
        this.fdtdUntreated.step(this.stepsPerFrame);
      }

      // Sample live listener acoustic pressure for Peak SPL meter (throttled to avoid per-frame GPU readback stalls)
      this.hudTick++;
      if (!this.fdtd.isGPU || this.hudTick % 3 === 0) {
        const pListener = Math.abs(this.fdtd.samplePressure(this.room.listener.x, this.room.listener.y));
        const instSpl = 58 + 20 * Math.log10(Math.max(1e-3, pListener * 18 + 0.08));
        this.smoothedSpl = this.smoothedSpl * 0.88 + Math.max(42, Math.min(112, instSpl)) * 0.12;
      }

      if (this.hudTick % 2 === 0) {
        this._updateInputMeterDOM(inputEnv);
      }

      if (this.hudTick % 6 === 0) {
        const splEl = document.getElementById('live-spl');
        if (splEl) splEl.textContent = `${this.smoothedSpl.toFixed(1)} dB`;
      }

      // Render viewport
      const visualAudioLevel = Math.max(this.binaural.getLiveLevel(), inputEnv.rms * 1.4);
      this.renderer.render({
        fdtd: this.fdtd,
        fdtdUntreated: this.fdtdUntreated,
        room: this.room,
        sources: this.sources,
        selectedSourceId: this.selectedSourceId,
        hoverSourceId: this.hoverSourceId,
        ensembleEntries: this.ensembleEntries,
        ensembleEntriesUntreated: this.ensembleEntriesUntreated,
        wallsUntreated: this.wallsUntreated,
        rayResult: this.rayResult,
        rayResultUntreated: this.rayResultUntreated,
        showWavefield: this.showWavefield,
        showHeatmap: this.showHeatmap,
        showRays: this.showRays,
        showModes: this.showModes,
        activeModeField: this.activeModeField,
        modeExciting: this.modeExciting,
        showCoverage: this.showCoverage,
        coverageMetric: this.coverageMetric,
        coverageScan: this.coverageScan,
        coverageScanUntreated: this.coverageScanUntreated,
        coverageHover: this.coverageHover,
        coverageFineMask: this._coverageFineMask,
        coverageFineMaskUntreated: this._coverageFineMaskUntreated,
        coverageFineNx: 192,
        coverageFineNy: 120,
        bandView: this.bandView,
        splitCompare: this.splitCompare,
        splitRatio: this.splitRatio,
        activeAudioMode: this.activeAudioMode,
        hoveredWallId: this.hoveredWallId,
        hoveredGroupId: this.hoveredGroupId,
        hoverTarget: this.hoverTarget,
        tool: this.tool,
        drawDraft: this.drawDraft,
        snapVertex: this.snapVertex,
        selectedMaterial: this.selectedMaterial,
        animTime: this.animTime,
        audioPlaying: this.binaural.isPlaying || this.binaural.micActive,
        audioLevel: visualAudioLevel,
        sourceElevationDeg: this.sourceElevationDeg,
        viewMode: this.viewMode,
        camera3D: this.camera3D,
        showCeiling3D: this.showCeiling3D,
        showPhotons3D: this.showPhotons3D,
        geometryVersion: this.geometryVersion,
      });

      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    window.__sonicGlass = new SonicGlassApp();
  });
}
