import './styles.css';
import {
  COATING_PRESET_LIST,
  COATING_PRESETS,
  CoatingPresetId,
} from './sim/coatings';
import {
  abbeNumber,
  GLASS_CATALOG,
  GlassId,
  SELECTABLE_GLASSES,
  sellmeierIndex,
} from './sim/glass';
import {
  analyzeOpticalSystem,
  BenchTraceOutput,
  DoeElement,
  GrinElement,
  LensElement,
  OpticalMetrics,
  OpticalSystem,
  PrismElement,
  traceBenchFan,
  TracedRayResult,
} from './sim/optics';
import { doeAbbeNumber, grinPitchMm } from './sim/grinDoe';
import {
  createOptimizerSession,
  OptimizationState,
  stepDampedLeastSquares,
} from './sim/optimizer';
import {
  brewsterAngle,
  DEFAULT_POLARIZATION_SETTINGS,
  PolarizationSettings,
} from './sim/polarization';
import {
  exportBenchSVG,
  exportPrescriptionJSON,
  importPrescriptionJSON,
} from './sim/prescription';
import { cloneSystem, OPTICAL_PRESETS } from './sim/presets';
import {
  clampSplitRatio,
  computeComparatorDelta,
  createPinnedReference,
  PinnedReferenceSnapshot,
} from './sim/comparator';
import {
  analyzeFocusPull,
  createDefaultFocusPullState,
  FocusPullAnalysis,
  FocusPullState,
  stepFocusPullPhase,
} from './sim/focusPull';
import {
  ChallengeEvaluation,
  ChallengeId,
  createChallengeStarterSystem,
  evaluateChallenges,
} from './sim/challenges';
import {
  BarrelMaterialId,
  DEFAULT_THERMAL_SETTINGS,
  NOMINAL_TEMPERATURE_C,
  ThermalSettings,
} from './sim/thermal';
import {
  computeWavefrontAndPSF,
  synthesizeInterferogram,
  WaveOpticsResult,
} from './sim/waveOptics';
import {
  computeMultiFieldMatrix,
  computeThroughFocusProfile,
  MultiFieldMatrixResult,
  ThroughFocusResult,
} from './sim/throughFocus';
import {
  Camera3DState,
  DEFAULT_CAMERA_3D,
  render3DCutawayBarrel,
  trace3DBundle,
} from './render/barrel3dRenderer';
import {
  BenchTransform,
  computeBenchTransform,
  hitTestBench,
  renderOpticalBench,
} from './render/benchRenderer';
import { StochasticCausticAccumulator } from './render/causticPass';
import {
  MtfCompareOverlay,
  renderCoherentPsf,
  renderInterferogram,
  renderMtfChart,
  renderMultiFieldMatrix,
  renderRayInterceptFan,
  renderSeidelChart,
  renderSpectralChart,
  renderSpotDiagram,
  renderThroughFocusChart,
  renderWavefrontMap,
  renderZernikeChart,
} from './render/diagnosticsRenderer';
import { hitTestGlassMap, renderGlassMap } from './render/glassMap';
import {
  POSTER_HEIGHT,
  POSTER_TOTAL_RAYS,
  POSTER_WIDTH,
  renderExhibitionPosterPNG,
} from './render/posterExporter';
import {
  SensorCompareOptions,
  SensorSceneId,
  VirtualSensorRenderer,
} from './render/sensorRenderer';
import {
  createInitialTourState,
  exitMuseumTour,
  getCurrentTourChapter,
  MUSEUM_TOUR_CHAPTERS,
  MuseumTourState,
  nextTourChapter,
  prevTourChapter,
  startMuseumTour,
  stepMuseumTour,
  toggleTourPlaying,
} from './sim/museumTour';
import {
  renderToleranceHistogram,
  runMonteCarloTolerancing,
  ToleranceAnalysisResult,
} from './sim/tolerancing';
import {
  formatRaysPerSec,
  PerfTelemetryTracker,
  renderPerfSparkline,
} from './render/perfHud';

// ============================================================================
// Application State
// ============================================================================

type DiagnosticsTab = 'core' | 'aberrations' | 'wavefront' | 'focus-ifg';
type BenchViewMode = '2d' | '3d';

interface AppState {
  system: OpticalSystem;
  activePresetId: string;
  selectedId: string | null;
  hoveredId: string | null;
  sceneId: SensorSceneId;
  diagTab: DiagnosticsTab;
  viewMode: BenchViewMode;
  camera3D: Camera3DState;
  showCaustics: boolean;
  showGrid: boolean;
  sweepActive: boolean;
  inspectorOpen: boolean;
  labsOpen: boolean;
  completedChallenges: Set<ChallengeId>;
  webcamActive: boolean;
  posterRendering: boolean;
  posterCancelRequested: boolean;
  /** M21 Live A/B Lens Comparator state */
  pinnedRef: PinnedReferenceSnapshot | null;
  compareActive: boolean;
  compareSplit: number;
  /** M22 Cinema Focus-Pull Rack & Breathing state */
  focusPull: FocusPullState;
  /** M25 Live Twyman-Green / Fizeau Interferogram reference tilt & phase-stepping state */
  ifgTiltX: number;
  ifgTiltY: number;
  ifgPhaseRad: number;
  /** M27 Guided Cinema Lens Museum Tour state */
  tour: MuseumTourState;
  /** M28 Last Monte Carlo Manufacturing Tolerancing result */
  toleranceResult: ToleranceAnalysisResult | null;
  /** M29 Real-Time Performance HUD visibility */
  perfHudOpen: boolean;
  pan: { z: number; y: number };
  zoom: number;
  dirtyPhysics: boolean;
  dirtySensor: boolean;
  optimizer: OptimizationState | null;
  optToastHideAt: number;
}

function ensurePolarization(sys: OpticalSystem): PolarizationSettings {
  if (!sys.polarization) {
    sys.polarization = { ...DEFAULT_POLARIZATION_SETTINGS };
  }
  return sys.polarization;
}

function ensureThermal(sys: OpticalSystem): ThermalSettings {
  if (!sys.thermal) {
    sys.thermal = { ...DEFAULT_THERMAL_SETTINGS };
  }
  return sys.thermal;
}

const initialSystem = cloneSystem(OPTICAL_PRESETS[0].create());
ensurePolarization(initialSystem);
ensureThermal(initialSystem);

const state: AppState = {
  system: initialSystem,
  activePresetId: OPTICAL_PRESETS[0].id,
  selectedId: initialSystem.elements[0]?.id ?? null,
  hoveredId: null,
  sceneId: initialSystem.defaultScene,
  diagTab: 'core',
  viewMode: '2d',
  camera3D: { ...DEFAULT_CAMERA_3D },
  showCaustics: true,
  showGrid: true,
  sweepActive: false,
  inspectorOpen: true,
  labsOpen: false,
  completedChallenges: new Set<ChallengeId>(),
  webcamActive: false,
  posterRendering: false,
  posterCancelRequested: false,
  pinnedRef: null,
  compareActive: false,
  compareSplit: 0.5,
  focusPull: createDefaultFocusPullState(),
  ifgTiltX: 5.0,
  ifgTiltY: 0.8,
  ifgPhaseRad: 0.0,
  tour: createInitialTourState(),
  toleranceResult: null,
  perfHudOpen: false,
  pan: { z: 0, y: 0 },
  zoom: 1.0,
  dirtyPhysics: true,
  dirtySensor: true,
  optimizer: null,
  optToastHideAt: 0,
};

// Cached simulation results
let cachedTrace: BenchTraceOutput | null = null;
let cachedMetrics: OpticalMetrics | null = null;
let cachedWave: WaveOpticsResult | null = null;
let cachedThroughFocus: ThroughFocusResult | null = null;
let cachedMultiField: MultiFieldMatrixResult | null = null;
let cachedBundle3D: TracedRayResult[] | null = null;
let cachedChallenges: ChallengeEvaluation[] = [];
let cachedFocusPull: FocusPullAnalysis | null = null;
let lastTransform: BenchTransform | null = null;
let activeWebcamStream: MediaStream | null = null;
const sensorRenderer = new VirtualSensorRenderer();
const causticAccumulator = new StochasticCausticAccumulator(6000);
const perfTracker = new PerfTelemetryTracker(60);

// ============================================================================
// DOM Element References
// ============================================================================

const benchCanvas = document.getElementById('bench-canvas') as HTMLCanvasElement;
const sensorCanvas = document.getElementById('sensor-canvas') as HTMLCanvasElement;
const spotCanvas = document.getElementById('diag-spot') as HTMLCanvasElement;
const mtfCanvas = document.getElementById('diag-mtf') as HTMLCanvasElement;
const spectralCanvas = document.getElementById('diag-spectral') as HTMLCanvasElement;

const presetBar = document.getElementById('preset-bar')!;
const elementChipsEl = document.getElementById('element-chips')!;
const elementEditorEl = document.getElementById('element-editor')!;
const inspectorPanel = document.getElementById('inspector-panel')!;
const optToastEl = document.getElementById('opt-toast')!;
const btnOptimize = document.getElementById('btn-optimize')!;
const btnPol = document.getElementById('btn-pol')!;

const hudPresetName = document.getElementById('hud-preset-name')!;
const hudPresetDesc = document.getElementById('hud-preset-desc')!;
const hudHint = document.getElementById('hud-hint')!;
const hudCursor = document.getElementById('hud-cursor')!;

const mEfl = document.getElementById('m-efl')!;
const mFnum = document.getElementById('m-fnum')!;
const mRms = document.getElementById('m-rms')!;
const mLca = document.getElementById('m-lca')!;
const mTrans = document.getElementById('m-trans')!;

// Global Sliders
const ctrlApEnabled = document.getElementById('ctrl-ap-enabled') as HTMLInputElement;
const ctrlApRadius = document.getElementById('ctrl-ap-radius') as HTMLInputElement;
const ctrlApBlades = document.getElementById('ctrl-ap-blades') as HTMLInputElement;
const ctrlApZ = document.getElementById('ctrl-ap-z') as HTMLInputElement;
const ctrlSensorZ = document.getElementById('ctrl-sensor-z') as HTMLInputElement;

const ctrlSrcAngle = document.getElementById('ctrl-src-angle') as HTMLInputElement;
const ctrlBeamH = document.getElementById('ctrl-beam-h') as HTMLInputElement;
const ctrlRayCount = document.getElementById('ctrl-ray-count') as HTMLInputElement;
const ctrlWlCount = document.getElementById('ctrl-wl-count') as HTMLInputElement;

const valApRadius = document.getElementById('val-ap-radius')!;
const valApBlades = document.getElementById('val-ap-blades')!;
const valApZ = document.getElementById('val-ap-z')!;
const valSensorZ = document.getElementById('val-sensor-z')!;
const valSrcAngle = document.getElementById('val-src-angle')!;
const valBeamH = document.getElementById('val-beam-h')!;
const valRayCount = document.getElementById('val-ray-count')!;
const valWlCount = document.getElementById('val-wl-count')!;

// M10 Polarization Controls
const ctrlPolEnabled = document.getElementById('ctrl-pol-enabled') as HTMLInputElement;
const ctrlPolAngle = document.getElementById('ctrl-pol-angle') as HTMLInputElement;
const ctrlPolQwp = document.getElementById('ctrl-pol-qwp') as HTMLInputElement;
const ctrlPolStress = document.getElementById('ctrl-pol-stress') as HTMLInputElement;
const valPolAngle = document.getElementById('val-pol-angle')!;
const valPolStress = document.getElementById('val-pol-stress')!;
const valPolMeta = document.getElementById('val-pol-meta')!;

// M12 Prescription & Snapshot Controls
const inputImportJson = document.getElementById('input-import-json') as HTMLInputElement;

// M17 Photo Upload & Guarded Webcam Controls
const sensorDropZone = document.getElementById('sensor-drop-zone')!;
const sensorDropOverlay = document.getElementById('sensor-drop-overlay')!;
const photoToolbar = document.getElementById('photo-toolbar')!;
const photoSourceTag = document.getElementById('photo-source-tag')!;
const btnUploadPhoto = document.getElementById('btn-upload-photo')!;
const btnWebcam = document.getElementById('btn-webcam')!;
const inputSensorPhoto = document.getElementById('input-sensor-photo') as HTMLInputElement;
const webcamVideo = document.getElementById('sensor-webcam-video') as HTMLVideoElement;

// M18 Thermal & Environmental Drift Controls
const ctrlThermalTemp = document.getElementById('ctrl-thermal-temp') as HTMLInputElement;
const ctrlBarrelMat = document.getElementById('ctrl-barrel-mat') as HTMLSelectElement;
const valThermalTemp = document.getElementById('val-thermal-temp')!;
const valThermalMeta = document.getElementById('val-thermal-meta')!;
const btnThermalReset = document.getElementById('btn-thermal-reset')!;

// M19 Guided Optical Physics Labs Drawer Controls
const btnLabs = document.getElementById('btn-labs')!;
const labsBadge = document.getElementById('labs-badge')!;
const labsDrawer = document.getElementById('labs-drawer')!;
const labsDrawerSub = document.getElementById('labs-drawer-sub')!;
const labsListEl = document.getElementById('labs-list')!;
const btnCloseLabs = document.getElementById('btn-close-labs')!;

// M20 HD Spectral Poster Export Controls
const btnExportPoster = document.getElementById('btn-export-poster')!;
const posterProgressWrap = document.getElementById('poster-progress-wrap')!;
const posterProgressFill = document.getElementById('poster-progress-fill')!;
const posterProgressText = document.getElementById('poster-progress-text')!;

// M21 Live A/B Lens Comparator Controls
const btnPinA = document.getElementById('btn-pin-a')!;
const btnAbToggle = document.getElementById('btn-ab-toggle')!;

// M22 Cinema Focus-Pull Rack Animator & Focus Breathing Controls
const btnFocusPull = document.getElementById('btn-focus-pull')!;
const ctrlFocusDist = document.getElementById('ctrl-focus-dist') as HTMLInputElement;
const valFocusDist = document.getElementById('val-focus-dist')!;
const valFocusMeta = document.getElementById('val-focus-meta')!;

// M27 Guided Cinema Lens Museum Tour Controls
const btnTour = document.getElementById('btn-tour')!;
const tourCardEl = document.getElementById('tour-card')!;
const tourStepEl = document.getElementById('tour-step')!;
const tourEraEl = document.getElementById('tour-era')!;
const tourBadgeEl = document.getElementById('tour-badge')!;
const tourTitleEl = document.getElementById('tour-title')!;
const tourNarrationEl = document.getElementById('tour-narration')!;
const tourProgressFill = document.getElementById('tour-progress-fill')!;
const btnTourPrev = document.getElementById('btn-tour-prev')!;
const btnTourPlay = document.getElementById('btn-tour-play')!;
const btnTourNext = document.getElementById('btn-tour-next')!;
const btnTourExit = document.getElementById('btn-tour-exit')!;

// M28 Monte Carlo Manufacturing Tolerancing Controls
const btnRunTolerance = document.getElementById('btn-run-tolerance')!;
const tolCanvas = document.getElementById('tol-canvas') as HTMLCanvasElement;
const valTolMeta = document.getElementById('val-tol-meta')!;

// M29 Real-Time Performance HUD Controls
const btnPerf = document.getElementById('btn-perf')!;
const perfHudEl = document.getElementById('perf-hud')!;
const perfFpsEl = document.getElementById('perf-fps')!;
const perfMsEl = document.getElementById('perf-ms')!;
const perfRaysEl = document.getElementById('perf-rays')!;
const perfSparkCanvas = document.getElementById('perf-sparkline') as HTMLCanvasElement;
const perfCausticsEl = document.getElementById('perf-caustics')!;
const perfFftEl = document.getElementById('perf-fft')!;

// ============================================================================
// HiDPI Canvas Sizing Utility
// ============================================================================

function syncCanvasSize(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
} {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function showToast(msg: string, durationMs = 2600): void {
  optToastEl.textContent = msg;
  optToastEl.classList.remove('hidden');
  state.optToastHideAt = performance.now() + durationMs;
}

function markDirty(sensorToo = true): void {
  state.dirtyPhysics = true;
  cachedWave = null;
  cachedThroughFocus = null;
  cachedMultiField = null;
  cachedBundle3D = null;
  causticAccumulator.reset();
  if (sensorToo) state.dirtySensor = true;
}

function update3DCursorTelemetry(): void {
  const yawDeg = ((state.camera3D.yaw * 180) / Math.PI).toFixed(0);
  const pitchDeg = ((state.camera3D.pitch * 180) / Math.PI).toFixed(0);
  hudCursor.textContent = `Yaw ${yawDeg}° · Pitch ${pitchDeg}° · ${state.camera3D.zoom.toFixed(2)}×`;
}

function syncViewMode(): void {
  document.querySelectorAll<HTMLButtonElement>('#view-toggle .view-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.viewMode);
  });
  if (state.viewMode === '3d') {
    hudHint.textContent = 'Drag to orbit 3D cutaway · Scroll zoom · Reset view';
    benchCanvas.style.cursor = 'grab';
    update3DCursorTelemetry();
  } else {
    hudHint.textContent = 'Drag elements, iris or sensor · Scroll zoom · Right-drag pan';
    hudCursor.textContent = 'z: 0.0 mm · y: 0.0 mm';
    benchCanvas.style.cursor = 'crosshair';
  }
}

function stopOptimizer(): void {
  state.optimizer = null;
  btnOptimize.classList.remove('running');
  btnOptimize.textContent = 'Optimize';
}

// ============================================================================
// Preset Loading & UI Synchronization
// ============================================================================

function buildPresetBar(): void {
  presetBar.innerHTML = '';
  for (const preset of OPTICAL_PRESETS) {
    const btn = document.createElement('button');
    btn.className = `preset-pill${preset.id === state.activePresetId ? ' active' : ''}`;
    btn.innerHTML = `<span>${preset.label}</span><span class="preset-badge">${preset.badge}</span>`;
    btn.addEventListener('click', () => loadPreset(preset.id));
    presetBar.appendChild(btn);
  }
}

function loadPreset(presetId: string): void {
  const preset = OPTICAL_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  stopOptimizer();
  optToastEl.classList.add('hidden');
  const prevPol = ensurePolarization(state.system);
  const prevThermal = ensureThermal(state.system);
  state.activePresetId = preset.id;
  state.system = cloneSystem(preset.create());
  state.system.polarization = { ...prevPol };
  state.system.thermal = {
    temperatureC: prevThermal.temperatureC,
    barrelMaterial: prevThermal.barrelMaterial,
  };
  state.selectedId = state.system.elements[0]?.id ?? null;
  state.sceneId = state.system.defaultScene;
  state.pan = { z: 0, y: 0 };
  state.zoom = 1.0;
  state.sweepActive = false;
  state.focusPull = createDefaultFocusPullState();
  cachedFocusPull = null;
  state.toleranceResult = null;

  document.getElementById('btn-sweep')!.classList.remove('active');
  document.getElementById('btn-ghosts')!.classList.toggle('active', state.system.showGhosts);

  buildPresetBar();
  syncSceneTabs();
  syncGlobalControls();
  syncComparatorControls();
  rebuildElementInspector();
  redrawTolerancePanel();
  markDirty(true);
}

function loadCustomSystem(sys: OpticalSystem, toastMsg?: string): void {
  stopOptimizer();
  state.system = sys;
  ensurePolarization(state.system);
  ensureThermal(state.system);
  state.activePresetId = sys.id;
  state.selectedId = sys.elements[0]?.id ?? null;
  state.sceneId = sys.defaultScene;
  state.pan = { z: 0, y: 0 };
  state.zoom = 1.0;
  state.sweepActive = false;
  state.focusPull = createDefaultFocusPullState();
  cachedFocusPull = null;
  state.toleranceResult = null;

  document.getElementById('btn-sweep')!.classList.remove('active');
  document.getElementById('btn-ghosts')!.classList.toggle('active', state.system.showGhosts);

  buildPresetBar();
  syncSceneTabs();
  syncGlobalControls();
  syncComparatorControls();
  rebuildElementInspector();
  redrawTolerancePanel();
  markDirty(true);
  if (toastMsg) showToast(toastMsg, 3200);
}

// ============================================================================
// M27 Guided Museum Tour · M28 Monte Carlo Tolerancing · M29 Performance HUD
// ============================================================================

function computeWaveTimed(metrics: OpticalMetrics): WaveOpticsResult {
  const t0 = performance.now();
  const wave = computeWavefrontAndPSF(state.system, metrics, 550);
  perfTracker.recordFftCompute(performance.now() - t0);
  return wave;
}

function syncTourUI(progress = 0): void {
  const active = state.tour.active;
  btnTour.classList.toggle('active', active);
  tourCardEl.classList.toggle('hidden', !active);
  if (!active) return;

  const ch = getCurrentTourChapter(state.tour);
  tourStepEl.textContent = `${ch.index} / ${MUSEUM_TOUR_CHAPTERS.length}`;
  tourEraEl.textContent = ch.era;
  tourBadgeEl.textContent = ch.badge;
  tourTitleEl.textContent = ch.title;
  tourNarrationEl.textContent = ch.narration;
  btnTourPlay.textContent = state.tour.playing ? 'Pause' : 'Play';
  btnTourPlay.classList.toggle('playing', state.tour.playing);
  tourProgressFill.style.width = `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`;
}

function applyTourChapter(): void {
  if (!state.tour.active) {
    syncTourUI(0);
    return;
  }
  const ch = getCurrentTourChapter(state.tour);
  loadPreset(ch.presetId);
  state.viewMode = ch.viewMode;
  state.diagTab = ch.diagTab;
  state.sceneId = ch.sceneId;
  state.system.showGhosts = ch.showGhosts;
  ensurePolarization(state.system).enabled = ch.polarizationEnabled;
  if (ch.ifgTiltX !== undefined) {
    state.ifgTiltX = ch.ifgTiltX;
    state.ifgTiltY = 0.8;
  }
  if (ch.camera3D) {
    state.camera3D = { ...ch.camera3D };
  }
  document.getElementById('btn-ghosts')!.classList.toggle('active', state.system.showGhosts);
  syncViewMode();
  syncSceneTabs();
  syncDiagTabs();
  syncGlobalControls();
  syncTourUI(0);
  markDirty(true);
}

function redrawTolerancePanel(): void {
  const res = state.toleranceResult;
  const c = syncCanvasSize(tolCanvas);
  renderToleranceHistogram(c.ctx, c.w, c.h, res);

  if (!res) {
    valTolMeta.textContent = 'R ±0.5% · d ±25µm · n ±0.0005 · 50 trials';
    valTolMeta.classList.remove('warn');
    return;
  }
  if (!res.valid) {
    valTolMeta.textContent = 'Focusing lens required for Monte Carlo yield';
    valTolMeta.classList.add('warn');
    return;
  }
  const fmtRms = (mm: number) =>
    mm < 0.995 ? `${Math.round(mm * 1000)}µm` : `${mm.toFixed(2)}mm`;
  valTolMeta.textContent = `P50 ${fmtRms(res.rmsP50Mm)} · P90 ${fmtRms(res.rmsP90Mm)} · MTF50 ${Math.round(res.mtf50P50 * 100)}% · Yield ${Math.round(res.passYieldPct)}%`;
  valTolMeta.classList.toggle('warn', res.passYieldPct < 80);
}

function updatePerfHudUI(): void {
  if (!state.perfHudOpen) return;
  const snap = perfTracker.getSnapshot();
  perfFpsEl.textContent = `${Math.round(snap.fps)} FPS`;
  perfMsEl.textContent = `${snap.avgFrameMs.toFixed(1)} ms`;
  perfRaysEl.textContent = formatRaysPerSec(snap.raysPerSec);
  const cDone = snap.causticSamples >= 1000 ? `${(snap.causticSamples / 1000).toFixed(1)}k` : `${snap.causticSamples}`;
  const cMax = `${Math.round(snap.causticMax / 1000)}k`;
  perfCausticsEl.textContent = `Caustics ${cDone}/${cMax}`;
  perfFftEl.textContent = snap.lastFftMs > 0 ? `FFT ${snap.lastFftMs.toFixed(1)} ms` : 'FFT -- ms';

  const sp = syncCanvasSize(perfSparkCanvas);
  renderPerfSparkline(sp.ctx, sp.w, sp.h, snap);
}

function syncComparatorControls(): void {
  const hasRef = state.pinnedRef !== null;
  btnPinA.classList.toggle('pinned', hasRef);
  btnPinA.title = hasRef
    ? `Reference A pinned: ${state.pinnedRef!.label} (click to re-pin current lens)`
    : 'Pin current lens prescription as Reference A (M21)';
  btnAbToggle.classList.toggle('active', state.compareActive && hasRef);
  sensorCanvas.style.cursor = state.compareActive && hasRef ? 'ew-resize' : 'default';
}

function syncFocusPullControls(metrics?: OpticalMetrics | null): void {
  const fp = state.focusPull;
  ctrlFocusDist.value = String(fp.focusNorm);
  btnFocusPull.classList.toggle('running', fp.animating);
  btnFocusPull.textContent = fp.animating ? 'Stop Pull' : 'Focus Pull';

  if (metrics) {
    cachedFocusPull = analyzeFocusPull(state.system, metrics, fp.focusNorm);
  }
  const analysis = cachedFocusPull;
  if (analysis && analysis.valid) {
    valFocusDist.textContent = analysis.distanceLabel;
    const breathSign = analysis.breathingPct >= 0 ? '+' : '';
    const sqStr = `${analysis.bokehSqueezeRatio.toFixed(2)}×`;
    const eyePct = Math.round(analysis.catsEyeVignetting * 100);
    valFocusMeta.textContent = `Δz +${analysis.imageShiftMm.toFixed(2)} mm · ΔFOV ${breathSign}${analysis.breathingPct.toFixed(1)}% · ${sqStr} · Eye ${eyePct}%`;
    valFocusMeta.classList.toggle('active', fp.enabled && (fp.animating || fp.focusNorm < 0.99));
  } else {
    valFocusDist.textContent = '∞';
    valFocusMeta.textContent = 'Focusing lens required for Gaussian conjugate rack';
    valFocusMeta.classList.remove('active');
  }
}

function syncSceneTabs(): void {
  document.querySelectorAll<HTMLButtonElement>('#scene-tabs .scene-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scene === state.sceneId);
  });
  const isPhotoTab = state.sceneId === 'user-photo';
  photoToolbar.classList.toggle('hidden', !isPhotoTab);
  photoSourceTag.textContent = sensorRenderer.photoLabel;
  photoSourceTag.classList.toggle('live', state.webcamActive);
  btnWebcam.classList.toggle('active', state.webcamActive);
  btnWebcam.textContent = state.webcamActive ? 'Stop Cam' : 'Webcam';
}

function syncDiagTabs(): void {
  document.querySelectorAll<HTMLButtonElement>('#diag-tabs .scene-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.diag === state.diagTab);
  });
  const isIfg = state.diagTab === 'focus-ifg';
  mtfCanvas.style.cursor = isIfg ? 'grab' : 'default';
  mtfCanvas.title = isIfg
    ? 'Twyman-Green / Fizeau Interferogram: Click to cycle reference tilt (Null/4λ/6λ/9λ) or drag to tilt reference flat'
    : '';
}

function formatPolarizerAngle(deg: number): string {
  const mod = ((deg % 180) + 180) % 180;
  if (mod < 3 || mod > 177) return `${Math.round(deg)}° (p-pol)`;
  if (Math.abs(mod - 90) < 3) return `${Math.round(deg)}° (s-pol)`;
  return `${Math.round(deg)}° (lin)`;
}

function syncPolarizationMeta(): void {
  const sys = state.system;
  const pol = ensurePolarization(sys);
  const refEl =
    sys.elements.find((e) => e.id === state.selectedId) ?? sys.elements[0];
  const glass = refEl ? refEl.glass : 'N-BK7';
  const nd = sellmeierIndex(glass, 587.56);
  const thetaBDeg = (brewsterAngle(1.0, nd) * 180) / Math.PI;
  const modeNote = pol.quarterWavePlate ? 'Circular QWP' : 'Rp = 0 at θB';
  valPolMeta.textContent = `Brewster θB = ${thetaBDeg.toFixed(1)}° (${GLASS_CATALOG[glass].shortName}) · ${modeNote}`;
}

function syncThermalControls(metrics?: OpticalMetrics | null): void {
  const th = ensureThermal(state.system);
  const dT = th.temperatureC - NOMINAL_TEMPERATURE_C;
  ctrlThermalTemp.value = String(th.temperatureC);
  ctrlBarrelMat.value = th.barrelMaterial;
  const signT = dT > 0 ? '+' : '';
  valThermalTemp.textContent = `${Math.round(th.temperatureC)}°C (Δ${signT}${Math.round(dT)}K)`;

  if (metrics && metrics.thermalDrift.valid) {
    const td = metrics.thermalDrift;
    const sBfl = td.deltaBflUm >= 0 ? '+' : '';
    const sDef = td.netDefocusUm >= 0 ? '+' : '';
    valThermalMeta.textContent = `ΔBFL ${sBfl}${td.deltaBflUm.toFixed(1)} µm · Defocus ${sDef}${td.netDefocusUm.toFixed(1)} µm · Range ${td.fullRangeDriftUm.toFixed(0)} µm`;
    valThermalMeta.classList.toggle('warn', Math.abs(td.netDefocusUm) > 20);
  } else if (metrics && !metrics.thermalDrift.valid) {
    const dnPpm = (metrics.thermalDrift.primaryDn * 1e6).toFixed(0);
    valThermalMeta.textContent = `Prism mode · Δn = ${dnPpm} ppm`;
    valThermalMeta.classList.remove('warn');
  }
}

function renderLabsDrawer(): void {
  const solvedCount = state.completedChallenges.size;
  labsBadge.textContent = `${solvedCount}/4`;
  labsBadge.classList.toggle('complete', solvedCount === 4);
  labsDrawerSub.textContent = `${solvedCount} of 4 challenges verified`;

  if (!state.labsOpen) return;

  labsListEl.innerHTML = '';
  for (const ev of cachedChallenges) {
    const isVerified = state.completedChallenges.has(ev.id);
    const card = document.createElement('div');
    card.className = `lab-card${ev.passed ? ' passed' : ''}`;

    const badgeClass = ev.passed ? 'pass' : isVerified ? 'verified' : '';
    const badgeLabel = ev.passed ? 'PASS ✓' : isVerified ? 'SOLVED ★' : `${ev.progress}%`;

    card.innerHTML = `
      <div class="lab-card-top">
        <span class="lab-card-title">${ev.index}. ${ev.title}</span>
        <span class="lab-badge ${badgeClass}">${badgeLabel}</span>
      </div>
      <div class="lab-goal">${ev.goalLabel}</div>
      <div class="lab-progress-track">
        <div class="lab-progress-fill" style="width: ${ev.progress}%"></div>
      </div>
      <div class="lab-readout-row">
        <span class="lab-readout">${ev.readout}</span>
        <button class="mini-btn" data-load-lab="${ev.id}" title="Load starter optical bench for this challenge">Load Lab</button>
      </div>
      <div class="lab-hint">${ev.hint}</div>
    `;

    const loadBtn = card.querySelector<HTMLButtonElement>('[data-load-lab]');
    if (loadBtn) {
      loadBtn.addEventListener('click', () => {
        const starter = createChallengeStarterSystem(ev.id);
        loadCustomSystem(starter, `Loaded Lab ${ev.index}: ${ev.title}`);
      });
    }
    labsListEl.appendChild(card);
  }
}

let initialChallengeEvalDone = false;

function evaluateAndSyncChallenges(metrics: OpticalMetrics, trace: BenchTraceOutput): void {
  cachedChallenges = evaluateChallenges(state.system, metrics, trace);
  for (const ev of cachedChallenges) {
    if (ev.passed && !state.completedChallenges.has(ev.id)) {
      state.completedChallenges.add(ev.id);
      if (initialChallengeEvalDone) {
        showToast(`Lab ${ev.index} Verified: ${ev.title}! (${state.completedChallenges.size}/4)`, 3400);
      }
    }
  }
  initialChallengeEvalDone = true;
  renderLabsDrawer();
}

function syncGlobalControls(): void {
  const sys = state.system;
  hudPresetName.textContent = sys.name;
  hudPresetDesc.textContent = sys.subtitle;

  ctrlApEnabled.checked = sys.aperture.enabled;
  ctrlApRadius.value = String(sys.aperture.radius);
  ctrlApBlades.value = String(sys.aperture.blades);
  ctrlApZ.value = String(sys.aperture.z);
  ctrlSensorZ.value = String(sys.sensorZ);

  valApRadius.textContent = `${sys.aperture.radius.toFixed(1)} mm`;
  valApBlades.textContent = sys.aperture.blades >= 12 ? 'Circular' : `${sys.aperture.blades} blades`;
  valApZ.textContent = `${sys.aperture.z.toFixed(1)} mm`;
  valSensorZ.textContent = `${sys.sensorZ.toFixed(1)} mm`;

  ctrlSrcAngle.value = String(sys.sourceAngleDeg);
  ctrlBeamH.value = String(sys.beamHalfHeight);
  ctrlRayCount.value = String(sys.rayCount);
  ctrlWlCount.value = String(sys.wavelengthCount);

  valSrcAngle.textContent = `${sys.sourceAngleDeg.toFixed(1)}°`;
  valBeamH.textContent = `${sys.beamHalfHeight.toFixed(1)} mm`;
  valRayCount.textContent = String(sys.rayCount);
  valWlCount.textContent = `${sys.wavelengthCount} λ`;

  document.querySelectorAll<HTMLButtonElement>('#ctrl-source-mode .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === sys.sourceMode);
  });

  // M10 Polarization controls sync
  const pol = ensurePolarization(sys);
  ctrlPolEnabled.checked = pol.enabled;
  ctrlPolAngle.value = String(pol.polarizerAngleDeg);
  ctrlPolQwp.checked = pol.quarterWavePlate;
  ctrlPolStress.value = String(pol.stressBirefringence);
  valPolAngle.textContent = formatPolarizerAngle(pol.polarizerAngleDeg);
  valPolStress.textContent = `${Math.round(pol.stressBirefringence * 100)}%`;
  btnPol.classList.toggle('active', pol.enabled);
  syncPolarizationMeta();

  // M18 Thermal controls sync
  syncThermalControls(cachedMetrics);

  // M22 Focus Pull controls sync
  syncFocusPullControls(cachedMetrics);
}

function rebuildElementInspector(): void {
  const sys = state.system;

  // Element selector chips
  elementChipsEl.innerHTML = '';
  for (const el of sys.elements) {
    const chip = document.createElement('button');
    chip.className = `el-chip${state.selectedId === el.id ? ' active' : ''}`;
    chip.textContent = el.name.split(' ').slice(0, 2).join(' ');
    chip.title = el.name;
    chip.addEventListener('click', () => {
      state.selectedId = el.id;
      rebuildElementInspector();
      syncPolarizationMeta();
    });
    elementChipsEl.appendChild(chip);
  }

  // Selected element editor
  elementEditorEl.innerHTML = '';
  const el = sys.elements.find((e) => e.id === state.selectedId);
  if (!el) {
    elementEditorEl.innerHTML = `<div class="glass-meta">Click any lens or prism on the bench to edit its optical prescription.</div>`;
    return;
  }

  // Glass Material Dropdown + Live Sellmeier n_d & Abbe V_d Badge
  const glassSelect = document.createElement('select');
  glassSelect.className = 'studio-select';
  for (const gid of SELECTABLE_GLASSES) {
    const opt = document.createElement('option');
    opt.value = gid;
    opt.textContent = `${GLASS_CATALOG[gid].name} (${GLASS_CATALOG[gid].category})`;
    opt.selected = gid === el.glass;
    glassSelect.appendChild(opt);
  }

  const glassMeta = document.createElement('div');
  glassMeta.className = 'glass-meta';
  const updateGlassMeta = (gid: GlassId) => {
    const nd = sellmeierIndex(gid, 587.56).toFixed(4);
    const vd = abbeNumber(gid).toFixed(1);
    glassMeta.textContent = `nd = ${nd} · Abbe Vd = ${vd} · ${GLASS_CATALOG[gid].category}`;
  };
  updateGlassMeta(el.glass);

  // M23 Interactive Schott Glass Map (V_d vs. n_d) Visual Selector
  const glassMapWrap = document.createElement('div');
  glassMapWrap.className = 'glass-map-wrap';
  const glassMapCanvas = document.createElement('canvas');
  glassMapCanvas.className = 'glass-map-canvas';
  glassMapCanvas.id = 'glass-map-canvas';
  glassMapCanvas.title = 'Click any glass dot on the Schott Map (Vd vs nd) to assign material live';
  glassMapWrap.appendChild(glassMapCanvas);

  let hoveredGlass: GlassId | null = null;
  const drawMap = () => {
    const rect = glassMapCanvas.getBoundingClientRect();
    const w = Math.max(160, Math.round(rect.width || 242));
    const h = Math.max(100, Math.round(rect.height || 126));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const tw = Math.round(w * dpr);
    const th = Math.round(h * dpr);
    if (glassMapCanvas.width !== tw || glassMapCanvas.height !== th) {
      glassMapCanvas.width = tw;
      glassMapCanvas.height = th;
    }
    const gctx = glassMapCanvas.getContext('2d')!;
    gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderGlassMap(gctx, w, h, el.glass, hoveredGlass);
  };

  glassMapCanvas.addEventListener('pointermove', (e) => {
    const rect = glassMapCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTestGlassMap(sx, sy, rect.width || 242, rect.height || 126);
    if (hit !== hoveredGlass) {
      hoveredGlass = hit;
      glassMapCanvas.style.cursor = hit ? 'pointer' : 'crosshair';
      drawMap();
    }
  });

  glassMapCanvas.addEventListener('pointerleave', () => {
    if (hoveredGlass !== null) {
      hoveredGlass = null;
      glassMapCanvas.style.cursor = 'crosshair';
      drawMap();
    }
  });

  glassMapCanvas.addEventListener('click', (e) => {
    const rect = glassMapCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTestGlassMap(sx, sy, rect.width || 242, rect.height || 126, 18);
    if (!hit) return;
    stopOptimizer();
    el.glass = hit;
    glassSelect.value = hit;
    updateGlassMeta(hit);
    syncPolarizationMeta();
    drawMap();
    markDirty(true);
    const nd = sellmeierIndex(hit, 587.56).toFixed(4);
    const vd = abbeNumber(hit).toFixed(1);
    showToast(`${el.name}: ${GLASS_CATALOG[hit].name} (nd ${nd} · Vd ${vd})`, 2200);
  });

  glassSelect.addEventListener('change', () => {
    stopOptimizer();
    el.glass = glassSelect.value as GlassId;
    updateGlassMeta(el.glass);
    syncPolarizationMeta();
    drawMap();
    markDirty(true);
  });

  elementEditorEl.appendChild(glassSelect);
  elementEditorEl.appendChild(glassMeta);
  elementEditorEl.appendChild(glassMapWrap);
  requestAnimationFrame(drawMap);

  if (el.kind === 'lens') {
    buildLensControls(el);
  } else if (el.kind === 'grin') {
    buildGrinControls(el);
  } else if (el.kind === 'doe') {
    buildDoeControls(el);
  } else {
    buildPrismControls(el);
  }

  // M07 Multi-Layer Thin-Film Coating Stack Selector + Apply-All Button
  const activePreset: CoatingPresetId =
    el.coatingPreset ?? (el.coatingThicknessNm > 0.1 ? 'mgf2-single' : 'uncoated');

  const coatHead = document.createElement('div');
  coatHead.className = 'coat-header';
  const coatLabel = document.createElement('span');
  coatLabel.textContent = 'THIN-FILM COATING STACK';
  const applyAllBtn = document.createElement('button');
  applyAllBtn.className = 'mini-btn';
  applyAllBtn.textContent = 'Apply All';
  applyAllBtn.title = 'Apply this coating stack to every element in the train';
  applyAllBtn.addEventListener('click', () => {
    for (const item of sys.elements) {
      item.coatingPreset = activePreset;
      item.coatingThicknessNm = el.coatingThicknessNm;
    }
    if (activePreset === 'dichroic-mirror' && !sys.showGhosts) {
      sys.showGhosts = true;
      document.getElementById('btn-ghosts')!.classList.add('active');
    }
    markDirty(true);
  });
  coatHead.appendChild(coatLabel);
  coatHead.appendChild(applyAllBtn);
  elementEditorEl.appendChild(coatHead);

  const coatSelect = document.createElement('select');
  coatSelect.className = 'studio-select';
  for (const cid of COATING_PRESET_LIST) {
    const opt = document.createElement('option');
    opt.value = cid;
    opt.textContent = COATING_PRESETS[cid].name;
    opt.selected = cid === activePreset;
    coatSelect.appendChild(opt);
  }
  coatSelect.addEventListener('change', () => {
    const nextCoat = coatSelect.value as CoatingPresetId;
    el.coatingPreset = nextCoat;
    if (nextCoat === 'uncoated') {
      el.coatingThicknessNm = 0;
    } else if (el.coatingThicknessNm < 10) {
      el.coatingThicknessNm = 99.6;
    }
    if (nextCoat === 'dichroic-mirror' && !sys.showGhosts) {
      sys.showGhosts = true;
      document.getElementById('btn-ghosts')!.classList.add('active');
    }
    rebuildElementInspector();
    markDirty(true);
  });
  elementEditorEl.appendChild(coatSelect);

  // Stack Design Wavelength / Thickness Tuning Slider (shifts multi-layer interference notch live!)
  if (activePreset !== 'uncoated') {
    const isMulti = activePreset === 'bbar-3layer' || activePreset === 'dichroic-mirror';
    addSliderControl(
      elementEditorEl,
      isMulti ? 'Stack Center λ₀' : 'MgF₂ Thickness',
      el.coatingThicknessNm,
      45,
      190,
      1,
      (v) =>
        isMulti
          ? `${Math.round((v / 99.64) * 550)} nm`
          : `${Math.round(v)} nm`,
      (v) => {
        el.coatingThicknessNm = v;
        markDirty(true);
      }
    );
  }

  // Footer with remove button
  const footer = document.createElement('div');
  footer.className = 'el-footer-row';
  const info = document.createElement('span');
  info.style.fontSize = '9.5px';
  info.style.color = 'var(--text-muted)';
  info.style.fontFamily = 'var(--mono)';
  info.textContent = el.name;
  footer.appendChild(info);

  if (sys.elements.length > 1) {
    const delBtn = document.createElement('button');
    delBtn.className = 'mini-btn danger';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', () => {
      sys.elements = sys.elements.filter((item) => item.id !== el.id);
      state.selectedId = sys.elements[0]?.id ?? null;
      rebuildElementInspector();
      markDirty(true);
    });
    footer.appendChild(delBtn);
  }
  elementEditorEl.appendChild(footer);
}

function buildLensControls(lens: LensElement): void {
  addSliderControl(
    elementEditorEl,
    'Axial Position (z)',
    lens.z,
    -62,
    46,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      lens.z = v;
      markDirty(true);
    }
  );

  const curFromR = (r: number) => (!Number.isFinite(r) || Math.abs(r) > 5000 ? 0 : 1000 / r);
  const rFromCur = (c: number) => (Math.abs(c) < 0.8 ? 1e7 : 1000 / c);
  const fmtR = (c: number) => (Math.abs(c) < 0.8 ? 'Flat ∞' : `${(1000 / c).toFixed(1)} mm`);

  addSliderControl(
    elementEditorEl,
    'Front Radius (R₁)',
    curFromR(lens.front.radiusY),
    -45,
    45,
    0.5,
    fmtR,
    (c) => {
      lens.front.radiusY = rFromCur(c);
      markDirty(true);
    }
  );

  addSliderControl(
    elementEditorEl,
    'Back Radius (R₂)',
    curFromR(lens.back.radiusY),
    -45,
    45,
    0.5,
    fmtR,
    (c) => {
      lens.back.radiusY = rFromCur(c);
      markDirty(true);
    }
  );

  addSliderControl(
    elementEditorEl,
    'Center Thickness (d)',
    lens.thickness,
    1.8,
    18,
    0.2,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      lens.thickness = v;
      markDirty(true);
    }
  );

  addSliderControl(
    elementEditorEl,
    'Aspheric Conic (k₁)',
    lens.front.conic ?? 0,
    -2.5,
    1.5,
    0.05,
    (v) => v.toFixed(2),
    (v) => {
      lens.front.conic = v;
      markDirty(true);
    }
  );
}

function buildPrismControls(prism: PrismElement): void {
  addSliderControl(
    elementEditorEl,
    'Axial Position (z)',
    prism.z,
    -50,
    45,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      prism.z = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Vertical Offset (y)',
    prism.y,
    -28,
    28,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      prism.y = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Rotation Angle',
    prism.angleDeg,
    -180,
    180,
    1,
    (v) => `${v.toFixed(0)}°`,
    (v) => {
      prism.angleDeg = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Prism Size (R)',
    prism.radius,
    10,
    38,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      prism.radius = v;
      markDirty(true);
    }
  );
}

function buildGrinControls(grin: GrinElement): void {
  const pitchInfo = document.createElement('div');
  pitchInfo.className = 'glass-meta';
  const updatePitch = () => {
    const p = grinPitchMm(grin.gradientG);
    const frac = Number.isFinite(p) ? grin.length / p : 0;
    pitchInfo.textContent = `Pitch P = ${p.toFixed(1)} mm · Rod = ${frac.toFixed(2)}P · RK4 Eikonal`;
  };
  updatePitch();
  elementEditorEl.appendChild(pitchInfo);

  // Parabolic vs Aberration-Free Sech profile toggle
  const profSeg = document.createElement('div');
  profSeg.className = 'segmented';
  profSeg.style.gridTemplateColumns = 'repeat(2, 1fr)';
  for (const [id, label] of [
    ['parabolic', 'Parabolic n(r)'],
    ['sech', 'Sech (Mikaelian)'],
  ] as const) {
    const btn = document.createElement('button');
    btn.className = `seg-btn${grin.profile === id ? ' active' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', () => {
      grin.profile = id;
      rebuildElementInspector();
      markDirty(true);
    });
    profSeg.appendChild(btn);
  }
  elementEditorEl.appendChild(profSeg);

  addSliderControl(
    elementEditorEl,
    'Axial Position (z)',
    grin.z,
    -64,
    35,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      grin.z = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Rod Length (L)',
    grin.length,
    8,
    68,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      grin.length = v;
      updatePitch();
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Gradient Const (g)',
    grin.gradientG,
    0.015,
    0.13,
    0.001,
    (v) => `${v.toFixed(3)} /mm`,
    (v) => {
      grin.gradientG = v;
      updatePitch();
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Aperture Radius',
    grin.apertureRadius,
    6,
    24,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      grin.apertureRadius = v;
      markDirty(true);
    }
  );
}

function buildDoeControls(doe: DoeElement): void {
  const doeInfo = document.createElement('div');
  doeInfo.className = 'glass-meta';
  doeInfo.textContent = `Diffractive Abbe Vd = ${doeAbbeNumber().toFixed(2)} (negative vs glass)`;
  elementEditorEl.appendChild(doeInfo);

  // Diffraction order selector (-1, +1, +2)
  const ordSeg = document.createElement('div');
  ordSeg.className = 'segmented';
  for (const ord of [-1, 1, 2]) {
    const btn = document.createElement('button');
    btn.className = `seg-btn${doe.diffractionOrder === ord ? ' active' : ''}`;
    btn.textContent = `Order m=${ord > 0 ? `+${ord}` : ord}`;
    btn.addEventListener('click', () => {
      doe.diffractionOrder = ord;
      rebuildElementInspector();
      markDirty(true);
    });
    ordSeg.appendChild(btn);
  }
  elementEditorEl.appendChild(ordSeg);

  addSliderControl(
    elementEditorEl,
    'Axial Position (z)',
    doe.z,
    -62,
    46,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      doe.z = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Design Focal (f₀)',
    doe.designFocalLengthMm,
    25,
    400,
    5,
    (v) => `${v.toFixed(0)} mm`,
    (v) => {
      doe.designFocalLengthMm = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Blaze λ₀',
    doe.designWavelengthNm,
    440,
    660,
    5,
    (v) => `${v.toFixed(0)} nm`,
    (v) => {
      doe.designWavelengthNm = v;
      markDirty(true);
    }
  );
  addSliderControl(
    elementEditorEl,
    'Aperture Radius',
    doe.apertureRadius,
    8,
    24,
    0.5,
    (v) => `${v.toFixed(1)} mm`,
    (v) => {
      doe.apertureRadius = v;
      markDirty(true);
    }
  );
}

function addSliderControl(
  container: HTMLElement,
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: (v: number) => string,
  onChange: (v: number) => void
): void {
  const row = document.createElement('div');
  row.className = 'slider-row';

  const head = document.createElement('div');
  head.className = 'slider-label';
  const nameSpan = document.createElement('span');
  nameSpan.textContent = label;
  const valSpan = document.createElement('span');
  valSpan.className = 'val';
  valSpan.textContent = format(value);
  head.appendChild(nameSpan);
  head.appendChild(valSpan);

  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(Math.min(max, Math.max(min, value)));

  input.addEventListener('input', () => {
    stopOptimizer();
    const v = parseFloat(input.value);
    valSpan.textContent = format(v);
    onChange(v);
  });

  row.appendChild(head);
  row.appendChild(input);
  container.appendChild(row);
}

// ============================================================================
// Wire Top Bar, Global Controls, Add Element Buttons & Interactive Dragging
// ============================================================================

function bindUIEvents(): void {
  // M11 Damped Least Squares Auto-Optimizer Button
  btnOptimize.addEventListener('click', () => {
    if (state.optimizer) {
      stopOptimizer();
      optToastEl.classList.add('hidden');
      return;
    }
    const session = createOptimizerSession(state.system, 24);
    if (!session) {
      optToastEl.textContent = 'DLS Optimizer requires at least one spherical lens element';
      optToastEl.classList.remove('hidden');
      state.optToastHideAt = performance.now() + 2600;
      return;
    }
    state.sweepActive = false;
    document.getElementById('btn-sweep')!.classList.remove('active');
    state.optimizer = session;
    btnOptimize.classList.add('running');
    btnOptimize.textContent = 'Stop DLS';
    optToastEl.textContent = `DLS Opt #0 · RMS ${session.initialRmsMm.toFixed(3)} mm`;
    optToastEl.classList.remove('hidden');
  });

  // Auto-Focus button
  document.getElementById('btn-autofocus')!.addEventListener('click', () => {
    stopOptimizer();
    if (!cachedMetrics) return;
    if (Math.abs(cachedMetrics.eflMm) > 1 && Number.isFinite(cachedMetrics.focalPlaneZ)) {
      state.system.sensorZ = Math.min(115, Math.max(15, cachedMetrics.focalPlaneZ));
      syncGlobalControls();
      markDirty(true);
    }
  });

  const btnSweep = document.getElementById('btn-sweep')!;
  btnSweep.addEventListener('click', () => {
    stopOptimizer();
    state.sweepActive = !state.sweepActive;
    btnSweep.classList.toggle('active', state.sweepActive);
  });

  const btnCaustics = document.getElementById('btn-caustics')!;
  btnCaustics.addEventListener('click', () => {
    state.showCaustics = !state.showCaustics;
    btnCaustics.classList.toggle('active', state.showCaustics);
    if (state.showCaustics) causticAccumulator.reset();
  });

  // M14 2D Bench <-> 3D Cutaway Cinema Barrel Toggle
  document.querySelectorAll<HTMLButtonElement>('#view-toggle .view-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.view as BenchViewMode;
      if (next === state.viewMode) return;
      state.viewMode = next;
      syncViewMode();
      if (state.viewMode === '2d') causticAccumulator.reset();
    });
  });

  const btnGhosts = document.getElementById('btn-ghosts')!;
  btnGhosts.addEventListener('click', () => {
    state.system.showGhosts = !state.system.showGhosts;
    btnGhosts.classList.toggle('active', state.system.showGhosts);
    markDirty(true);
  });

  // M10 Top-bar Polarization Overlay Toggle
  const togglePolarization = (enabled: boolean) => {
    const pol = ensurePolarization(state.system);
    pol.enabled = enabled;
    btnPol.classList.toggle('active', pol.enabled);
    ctrlPolEnabled.checked = pol.enabled;
    syncPolarizationMeta();
    markDirty(false);
  };

  btnPol.addEventListener('click', () => {
    const pol = ensurePolarization(state.system);
    togglePolarization(!pol.enabled);
  });

  document.getElementById('btn-reset-view')!.addEventListener('click', () => {
    if (state.viewMode === '3d') {
      state.camera3D = { ...DEFAULT_CAMERA_3D };
      update3DCursorTelemetry();
    } else {
      state.pan = { z: 0, y: 0 };
      state.zoom = 1.0;
      causticAccumulator.reset();
    }
  });

  const btnInspector = document.getElementById('btn-inspector')!;
  btnInspector.addEventListener('click', () => {
    state.inspectorOpen = !state.inspectorOpen;
    inspectorPanel.classList.toggle('collapsed', !state.inspectorOpen);
    btnInspector.classList.toggle('active', state.inspectorOpen);
  });

  // Virtual camera scene tabs
  document.querySelectorAll<HTMLButtonElement>('#scene-tabs .scene-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.sceneId = btn.dataset.scene as SensorSceneId;
      syncSceneTabs();
      state.dirtySensor = true;
    });
  });

  // M13 + M09 + M24-M26 Diagnostics bay mode tabs (Core / Aberrations / Wavefront / TF·IFG)
  document.querySelectorAll<HTMLButtonElement>('#diag-tabs .scene-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.diagTab = btn.dataset.diag as DiagnosticsTab;
      syncDiagTabs();
      if (cachedMetrics) renderDiagnosticsPanel(cachedMetrics);
    });
  });

  // M25 Interactive Twyman-Green / Fizeau Reference-Mirror Tilt Control (click to cycle, drag to steer)
  let ifgDragging = false;
  let ifgMoved = false;
  let ifgStartX = 0;
  let ifgStartY = 0;
  let ifgOrigTiltX = 5.0;
  let ifgOrigTiltY = 0.8;
  const tiltPresets = [0, 4, 6, 9];

  mtfCanvas.addEventListener('pointerdown', (e) => {
    if (state.diagTab !== 'focus-ifg') return;
    ifgDragging = true;
    ifgMoved = false;
    ifgStartX = e.clientX;
    ifgStartY = e.clientY;
    ifgOrigTiltX = state.ifgTiltX;
    ifgOrigTiltY = state.ifgTiltY;
    mtfCanvas.setPointerCapture(e.pointerId);
    mtfCanvas.style.cursor = 'grabbing';
  });

  mtfCanvas.addEventListener('pointermove', (e) => {
    if (!ifgDragging || state.diagTab !== 'focus-ifg') return;
    const dx = e.clientX - ifgStartX;
    const dy = e.clientY - ifgStartY;
    if (Math.hypot(dx, dy) > 3) ifgMoved = true;
    state.ifgTiltX = Math.max(-12, Math.min(12, ifgOrigTiltX + dx * 0.12));
    state.ifgTiltY = Math.max(-12, Math.min(12, ifgOrigTiltY - dy * 0.12));
    if (cachedMetrics) renderInterferogramOnly(cachedMetrics);
  });

  const endIfgDrag = (e: PointerEvent) => {
    if (!ifgDragging) return;
    ifgDragging = false;
    mtfCanvas.style.cursor = state.diagTab === 'focus-ifg' ? 'grab' : 'default';
    try {
      mtfCanvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (!ifgMoved && state.diagTab === 'focus-ifg') {
      const idx = tiltPresets.findIndex((t) => Math.abs(t - state.ifgTiltX) < 0.9);
      const next = tiltPresets[(idx + 1) % tiltPresets.length];
      state.ifgTiltX = next;
      state.ifgTiltY = next === 0 ? 0 : 0.8;
      if (cachedMetrics) renderInterferogramOnly(cachedMetrics);
    }
  };
  mtfCanvas.addEventListener('pointerup', endIfgDrag);
  mtfCanvas.addEventListener('pointercancel', endIfgDrag);

  // Add Lens / Prism / GRIN / DOE buttons
  document.getElementById('btn-add-lens')!.addEventListener('click', () => {
    stopOptimizer();
    const id = `lens-${Date.now().toString(36)}`;
    const newLens: LensElement = {
      id,
      kind: 'lens',
      name: `L${state.system.elements.length + 1} Singlet`,
      z: 0,
      thickness: 6.0,
      apertureRadius: 19,
      front: { radiusY: 55, conic: 0 },
      back: { radiusY: -55, conic: 0 },
      glass: 'N-BK7',
      coatingPreset: 'bbar-3layer',
      coatingIndex: 1.38,
      coatingThicknessNm: 99.6,
    };
    state.system.elements.push(newLens);
    state.selectedId = id;
    rebuildElementInspector();
    syncPolarizationMeta();
    markDirty(true);
  });

  document.getElementById('btn-add-prism')!.addEventListener('click', () => {
    stopOptimizer();
    const id = `prism-${Date.now().toString(36)}`;
    const newPrism: PrismElement = {
      id,
      kind: 'prism',
      name: `P${state.system.elements.length + 1} SF11 Prism`,
      z: 4,
      y: 0,
      radius: 22,
      sides: 3,
      angleDeg: 90,
      glass: 'N-SF11',
      coatingPreset: 'uncoated',
      coatingIndex: 1.38,
      coatingThicknessNm: 0,
    };
    state.system.elements.push(newPrism);
    state.selectedId = id;
    rebuildElementInspector();
    syncPolarizationMeta();
    markDirty(true);
  });

  document.getElementById('btn-add-grin')!.addEventListener('click', () => {
    stopOptimizer();
    const id = `grin-${Date.now().toString(36)}`;
    const newGrin: GrinElement = {
      id,
      kind: 'grin',
      name: `G${state.system.elements.length + 1} GRIN Rod`,
      z: -32,
      length: 36,
      apertureRadius: 16,
      gradientG: 0.068,
      profile: 'sech',
      glass: 'N-BK7',
      coatingPreset: 'bbar-3layer',
      coatingIndex: 1.38,
      coatingThicknessNm: 99.6,
    };
    state.system.elements.push(newGrin);
    state.selectedId = id;
    rebuildElementInspector();
    syncPolarizationMeta();
    markDirty(true);
    showToast('Added RK4 Gradient-Index (GRIN) Rod Lens');
  });

  document.getElementById('btn-add-doe')!.addEventListener('click', () => {
    stopOptimizer();
    const id = `doe-${Date.now().toString(36)}`;
    const newDoe: DoeElement = {
      id,
      kind: 'doe',
      name: `D${state.system.elements.length + 1} Fresnel DOE`,
      z: 14,
      thickness: 2.4,
      apertureRadius: 17.5,
      designFocalLengthMm: 160,
      designWavelengthNm: 550,
      diffractionOrder: 1,
      glass: 'FUSED_SILICA',
      coatingPreset: 'bbar-3layer',
      coatingIndex: 1.38,
      coatingThicknessNm: 99.6,
    };
    state.system.elements.push(newDoe);
    state.selectedId = id;
    rebuildElementInspector();
    syncPolarizationMeta();
    markDirty(true);
    showToast('Added Negative-Dispersion Fresnel DOE Lens');
  });

  // Aperture & Sensor controls
  ctrlApEnabled.addEventListener('change', () => {
    state.system.aperture.enabled = ctrlApEnabled.checked;
    markDirty(true);
  });
  ctrlApRadius.addEventListener('input', () => {
    state.system.aperture.radius = parseFloat(ctrlApRadius.value);
    valApRadius.textContent = `${state.system.aperture.radius.toFixed(1)} mm`;
    markDirty(true);
  });
  ctrlApBlades.addEventListener('input', () => {
    const b = parseInt(ctrlApBlades.value, 10);
    state.system.aperture.blades = b;
    valApBlades.textContent = b >= 12 ? 'Circular' : `${b} blades`;
    markDirty(true);
  });
  ctrlApZ.addEventListener('input', () => {
    state.system.aperture.z = parseFloat(ctrlApZ.value);
    valApZ.textContent = `${state.system.aperture.z.toFixed(1)} mm`;
    markDirty(true);
  });
  ctrlSensorZ.addEventListener('input', () => {
    stopOptimizer();
    state.focusPull.animating = false;
    state.system.sensorZ = parseFloat(ctrlSensorZ.value);
    valSensorZ.textContent = `${state.system.sensorZ.toFixed(1)} mm`;
    syncFocusPullControls(cachedMetrics);
    markDirty(true);
  });

  // M21 Live A/B Lens Comparator (Pin A, A|B Toggle & Interactive Sensor Split-Wipe Divider)
  const pinCurrentAsReferenceA = () => {
    const metrics = cachedMetrics ?? analyzeOpticalSystem(state.system);
    state.pinnedRef = createPinnedReference(state.system, metrics);
    state.compareActive = true;
    syncComparatorControls();
    if (cachedMetrics) renderDiagnosticsPanel(cachedMetrics);
    state.dirtySensor = true;
    showToast(`Pinned Ref A: ${state.pinnedRef.label} · Edit Lens B or drag A|B wipe`, 3000);
  };

  btnPinA.addEventListener('click', () => {
    pinCurrentAsReferenceA();
  });

  btnAbToggle.addEventListener('click', () => {
    if (!state.pinnedRef) {
      pinCurrentAsReferenceA();
      return;
    }
    state.compareActive = !state.compareActive;
    syncComparatorControls();
    if (cachedMetrics) renderDiagnosticsPanel(cachedMetrics);
    state.dirtySensor = true;
    showToast(
      state.compareActive
        ? `A|B Compare ON (Ref A: ${state.pinnedRef.label})`
        : 'A|B Compare OFF (Ref A stays pinned)',
      2200
    );
  });

  let draggingSensorSplit = false;
  const updateSensorSplitFromPointer = (clientX: number) => {
    const rect = sensorCanvas.getBoundingClientRect();
    if (rect.width <= 1) return;
    state.compareSplit = clampSplitRatio((clientX - rect.left) / rect.width);
    state.dirtySensor = true;
  };

  sensorCanvas.addEventListener('pointerdown', (e) => {
    if (!state.compareActive || !state.pinnedRef) return;
    draggingSensorSplit = true;
    sensorCanvas.setPointerCapture(e.pointerId);
    updateSensorSplitFromPointer(e.clientX);
  });

  sensorCanvas.addEventListener('pointermove', (e) => {
    if (!state.compareActive || !state.pinnedRef) {
      sensorCanvas.style.cursor = 'default';
      return;
    }
    sensorCanvas.style.cursor = 'ew-resize';
    if (draggingSensorSplit) {
      updateSensorSplitFromPointer(e.clientX);
    }
  });

  const endSensorSplitDrag = (e: PointerEvent) => {
    if (!draggingSensorSplit) return;
    draggingSensorSplit = false;
    try {
      sensorCanvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
  };
  sensorCanvas.addEventListener('pointerup', endSensorSplitDrag);
  sensorCanvas.addEventListener('pointercancel', endSensorSplitDrag);

  // M22 Cinema Focus-Pull Rack Animator & Object Distance Slider
  const applyFocusPullPosition = (focusNorm: number, enableMode = true) => {
    state.focusPull.focusNorm = Math.min(1, Math.max(0, focusNorm));
    if (enableMode) state.focusPull.enabled = true;
    if (cachedMetrics) {
      const analysis = analyzeFocusPull(state.system, cachedMetrics, state.focusPull.focusNorm);
      cachedFocusPull = analysis;
      if (analysis.valid) {
        state.system.sensorZ = analysis.targetSensorZ;
        ctrlSensorZ.value = String(state.system.sensorZ);
        valSensorZ.textContent = `${state.system.sensorZ.toFixed(1)} mm`;
      }
      syncFocusPullControls(cachedMetrics);
    }
    markDirty(true);
  };

  btnFocusPull.addEventListener('click', () => {
    stopOptimizer();
    if (state.focusPull.animating) {
      state.focusPull.animating = false;
      syncFocusPullControls(cachedMetrics);
      showToast(`Focus Pull paused at ${cachedFocusPull?.distanceLabel ?? '∞'}`);
      return;
    }
    const checkMetrics = cachedMetrics ?? analyzeOpticalSystem(state.system);
    const probe = analyzeFocusPull(state.system, checkMetrics, state.focusPull.focusNorm);
    if (!probe.valid) {
      showToast('Focus Pull requires a focusing lens system (EFL > 5 mm)', 2600);
      return;
    }
    // Start smoothly from current focusNorm without sudden jump
    state.focusPull.enabled = true;
    state.focusPull.animating = true;
    state.focusPull.phaseRad = Math.acos(Math.max(-1, Math.min(1, 2 * state.focusPull.focusNorm - 1)));
    syncFocusPullControls(checkMetrics);
    showToast('Cinema Focus Pull active: Near 0.80 m ↔ ∞', 2400);
  });

  ctrlFocusDist.addEventListener('input', () => {
    stopOptimizer();
    state.focusPull.animating = false;
    applyFocusPullPosition(parseFloat(ctrlFocusDist.value), true);
  });

  // Source controls
  document.querySelectorAll<HTMLButtonElement>('#ctrl-source-mode .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.system.sourceMode = btn.dataset.mode as OpticalSystem['sourceMode'];
      syncGlobalControls();
      markDirty(true);
    });
  });

  ctrlSrcAngle.addEventListener('input', () => {
    state.system.sourceAngleDeg = parseFloat(ctrlSrcAngle.value);
    valSrcAngle.textContent = `${state.system.sourceAngleDeg.toFixed(1)}°`;
    markDirty(true);
  });
  ctrlBeamH.addEventListener('input', () => {
    state.system.beamHalfHeight = parseFloat(ctrlBeamH.value);
    valBeamH.textContent = `${state.system.beamHalfHeight.toFixed(1)} mm`;
    markDirty(true);
  });
  ctrlRayCount.addEventListener('input', () => {
    state.system.rayCount = parseInt(ctrlRayCount.value, 10);
    valRayCount.textContent = String(state.system.rayCount);
    markDirty(false);
  });
  ctrlWlCount.addEventListener('input', () => {
    state.system.wavelengthCount = parseInt(ctrlWlCount.value, 10);
    valWlCount.textContent = `${state.system.wavelengthCount} λ`;
    markDirty(false);
  });

  // M18 Thermal & Environmental Optical Drift Controls
  ctrlThermalTemp.addEventListener('input', () => {
    const th = ensureThermal(state.system);
    th.temperatureC = parseFloat(ctrlThermalTemp.value);
    syncThermalControls(cachedMetrics);
    markDirty(true);
  });
  ctrlBarrelMat.addEventListener('change', () => {
    const th = ensureThermal(state.system);
    th.barrelMaterial = ctrlBarrelMat.value as BarrelMaterialId;
    syncThermalControls(cachedMetrics);
    markDirty(true);
  });
  btnThermalReset.addEventListener('click', () => {
    const th = ensureThermal(state.system);
    th.temperatureC = NOMINAL_TEMPERATURE_C;
    syncThermalControls(cachedMetrics);
    markDirty(true);
  });

  // M19 Guided Optical Physics Labs Drawer Toggle
  const setLabsOpen = (open: boolean) => {
    state.labsOpen = open;
    labsDrawer.classList.toggle('hidden', !open);
    btnLabs.classList.toggle('active', open);
    if (open) renderLabsDrawer();
  };
  btnLabs.addEventListener('click', () => setLabsOpen(!state.labsOpen));
  btnCloseLabs.addEventListener('click', () => setLabsOpen(false));

  // M27 Guided Cinema Lens Museum Tour Controls
  btnTour.addEventListener('click', () => {
    if (state.tour.active) {
      state.tour = exitMuseumTour(state.tour);
      syncTourUI(0);
      showToast('Exited Cinema Lens Museum Tour', 2000);
    } else {
      if (state.labsOpen) setLabsOpen(false);
      state.tour = startMuseumTour(0);
      applyTourChapter();
    }
  });

  btnTourPrev.addEventListener('click', () => {
    state.tour = prevTourChapter(state.tour);
    applyTourChapter();
  });

  btnTourNext.addEventListener('click', () => {
    state.tour = nextTourChapter(state.tour);
    applyTourChapter();
  });

  btnTourPlay.addEventListener('click', () => {
    state.tour = toggleTourPlaying(state.tour);
    const ch = getCurrentTourChapter(state.tour);
    syncTourUI(state.tour.elapsedSec / Math.max(1, ch.durationSec));
  });

  btnTourExit.addEventListener('click', () => {
    state.tour = exitMuseumTour(state.tour);
    syncTourUI(0);
  });

  // M28 Monte Carlo Manufacturing Tolerancing Analyzer (50 Seeded Trials)
  btnRunTolerance.addEventListener('click', () => {
    stopOptimizer();
    const res = runMonteCarloTolerancing(state.system, {
      trials: 50,
      seed: 202607,
      radiusPct: 0.005,
      thicknessMm: 0.025,
      indexDelta: 0.0005,
    });
    state.toleranceResult = res;
    redrawTolerancePanel();
    if (res.valid) {
      const fmtTol = (mm: number) =>
        mm < 0.995 ? `${Math.round(mm * 1000)}µm` : `${mm.toFixed(2)}mm`;
      showToast(
        `50× Tolerance: P50 ${fmtTol(res.rmsP50Mm)} · P90 ${fmtTol(res.rmsP90Mm)} · Yield ${Math.round(res.passYieldPct)}%`,
        3400
      );
    } else {
      showToast('Monte Carlo Tolerancing requires a focusing lens element', 2600);
    }
  });

  // M29 Real-Time Frame-Budget & Ray-Throughput Performance HUD Toggle
  btnPerf.addEventListener('click', () => {
    state.perfHudOpen = !state.perfHudOpen;
    btnPerf.classList.toggle('active', state.perfHudOpen);
    perfHudEl.classList.toggle('hidden', !state.perfHudOpen);
    if (state.perfHudOpen) {
      if (!cachedWave && cachedMetrics) {
        cachedWave = computeWaveTimed(cachedMetrics);
      }
      updatePerfHudUI();
    }
  });

  // M17 User Photo Upload, Drag-and-Drop & Guarded Live Webcam Convolution
  const stopWebcam = () => {
    if (activeWebcamStream) {
      for (const track of activeWebcamStream.getTracks()) {
        track.stop();
      }
      activeWebcamStream = null;
    }
    webcamVideo.srcObject = null;
    state.webcamActive = false;
    sensorRenderer.setWebcamActive(false);
    syncSceneTabs();
    state.dirtySensor = true;
  };

  const loadPhotoFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      showToast('Please select a PNG, JPG, or WebP image file', 2800);
      return;
    }
    if (state.webcamActive) stopWebcam();
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const shortName = file.name.replace(/\.[^.]+$/, '').slice(0, 16) || 'Custom Photo';
      sensorRenderer.setCustomPhoto(img, img.naturalWidth, img.naturalHeight, shortName);
      URL.revokeObjectURL(objUrl);
      state.sceneId = 'user-photo';
      syncSceneTabs();
      state.dirtySensor = true;
      showToast(`Loaded "${file.name}" into Virtual Camera Sensor`);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      showToast('Could not decode image file — try PNG, JPG, or WebP', 3000);
    };
    img.src = objUrl;
  };

  btnUploadPhoto.addEventListener('click', () => {
    inputSensorPhoto.value = '';
    inputSensorPhoto.click();
  });

  inputSensorPhoto.addEventListener('change', () => {
    const file = inputSensorPhoto.files?.[0];
    if (file) loadPhotoFile(file);
  });

  sensorDropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    sensorDropOverlay.classList.remove('hidden');
  });
  sensorDropZone.addEventListener('dragleave', (e) => {
    if (e.target === sensorDropZone || !sensorDropZone.contains(e.relatedTarget as Node | null)) {
      sensorDropOverlay.classList.add('hidden');
    }
  });
  sensorDropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    sensorDropOverlay.classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (file) loadPhotoFile(file);
  });

  btnWebcam.addEventListener('click', async () => {
    if (state.webcamActive) {
      stopWebcam();
      showToast('Webcam feed stopped');
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showToast('Webcam unavailable in this browser — upload or drop a photo instead', 3400);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      activeWebcamStream = stream;
      webcamVideo.srcObject = stream;
      await webcamVideo.play();
      state.webcamActive = true;
      state.sceneId = 'user-photo';
      sensorRenderer.setWebcamActive(true);
      syncSceneTabs();
      state.dirtySensor = true;
      showToast('Live webcam optical convolution active');
    } catch {
      stopWebcam();
      showToast('Webcam permission unavailable — falling back to photo mode', 3400);
    }
  });

  // M10 Inspector Polarization Controls
  ctrlPolEnabled.addEventListener('change', () => {
    togglePolarization(ctrlPolEnabled.checked);
  });
  ctrlPolAngle.addEventListener('input', () => {
    const pol = ensurePolarization(state.system);
    pol.polarizerAngleDeg = parseFloat(ctrlPolAngle.value);
    valPolAngle.textContent = formatPolarizerAngle(pol.polarizerAngleDeg);
    if (!pol.enabled) togglePolarization(true);
    else markDirty(false);
  });
  ctrlPolQwp.addEventListener('change', () => {
    const pol = ensurePolarization(state.system);
    pol.quarterWavePlate = ctrlPolQwp.checked;
    syncPolarizationMeta();
    if (!pol.enabled) togglePolarization(true);
    else markDirty(false);
  });
  ctrlPolStress.addEventListener('input', () => {
    const pol = ensurePolarization(state.system);
    pol.stressBirefringence = parseFloat(ctrlPolStress.value);
    valPolStress.textContent = `${Math.round(pol.stressBirefringence * 100)}%`;
    if (!pol.enabled) togglePolarization(true);
  });

  // M12 Prescription JSON Export/Import & PNG/SVG Snapshot Export
  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const slugify = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'photonic-bench';

  document.getElementById('btn-export-json')!.addEventListener('click', () => {
    const json = exportPrescriptionJSON(state.system);
    triggerDownload(
      new Blob([json], { type: 'application/json' }),
      `${slugify(state.system.name)}.prescription.json`
    );
    showToast(`Exported ${state.system.elements.length}-element JSON prescription`);
  });

  document.getElementById('btn-import-json')!.addEventListener('click', () => {
    inputImportJson.value = '';
    inputImportJson.click();
  });

  inputImportJson.addEventListener('change', () => {
    const file = inputImportJson.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = importPrescriptionJSON(String(reader.result ?? ''));
        loadCustomSystem(
          imported,
          `Imported "${imported.name}" (${imported.elements.length} elements)`
        );
      } catch (err) {
        showToast(
          `Import failed: ${err instanceof Error ? err.message : 'Invalid prescription JSON'}`,
          3800
        );
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('btn-export-png')!.addEventListener('click', () => {
    benchCanvas.toBlob((blob) => {
      if (!blob) return;
      triggerDownload(blob, `${slugify(state.system.name)}.bench.png`);
      showToast('Saved high-res PNG optical bench snapshot');
    }, 'image/png');
  });

  document.getElementById('btn-export-svg')!.addEventListener('click', () => {
    if (!cachedTrace || !cachedMetrics) return;
    const svg = exportBenchSVG(state.system, cachedTrace, cachedMetrics);
    triggerDownload(
      new Blob([svg], { type: 'image/svg+xml' }),
      `${slugify(state.system.name)}.schematic.svg`
    );
    showToast('Saved vector SVG optical schematic');
  });

  // M20 High-Resolution Offline 50,000-Ray 2560×1440 HDR Exhibition Poster Export
  btnExportPoster.addEventListener('click', async () => {
    if (state.posterRendering) {
      state.posterCancelRequested = true;
      posterProgressText.textContent = 'Cancelling render…';
      return;
    }

    state.posterRendering = true;
    state.posterCancelRequested = false;
    btnExportPoster.classList.add('rendering');
    btnExportPoster.textContent = 'Cancel HD Poster Render';
    posterProgressWrap.classList.remove('hidden');
    posterProgressFill.style.width = '2%';
    posterProgressText.textContent = `Tracing 0 / ${POSTER_TOTAL_RAYS.toLocaleString()} spectral rays…`;

    try {
      const snapshotSystem = cloneSystem(state.system);
      const out = await renderExhibitionPosterPNG(snapshotSystem, cachedMetrics ?? undefined, {
        width: POSTER_WIDTH,
        height: POSTER_HEIGHT,
        totalRays: POSTER_TOTAL_RAYS,
        chunkRays: 1600,
        pan: { ...state.pan },
        zoom: state.zoom,
        isCancelled: () => state.posterCancelRequested,
        onProgress: (p) => {
          posterProgressFill.style.width = `${Math.round(p.fraction * 100)}%`;
          if (p.stage === 'tracing') {
            posterProgressText.textContent = `Tracing ${p.raysDone.toLocaleString()} / ${p.totalRays.toLocaleString()} rays (${Math.round(p.fraction * 100)}%)`;
          } else if (p.stage === 'tonemapping') {
            posterProgressText.textContent = 'ACES filmic HDR tone-mapping (2560×1440)…';
          } else if (p.stage === 'compositing') {
            posterProgressText.textContent = 'Compositing optical bench & exhibition plate…';
          } else if (p.stage === 'encoding') {
            posterProgressText.textContent = 'Encoding lossless 2560×1440 PNG…';
          }
        },
      });

      if (out) {
        triggerDownload(out.blob, `${slugify(snapshotSystem.name)}.poster-2560x1440.png`);
        showToast(
          `Exported 2560×1440 HDR Poster (${out.totalRays.toLocaleString()} rays in ${(out.elapsedMs / 1000).toFixed(1)}s)`,
          3600
        );
      } else {
        showToast('HD Poster render cancelled');
      }
    } catch (err) {
      showToast(
        `HD Poster export failed: ${err instanceof Error ? err.message : 'Unexpected error'}`,
        3600
      );
    } finally {
      state.posterRendering = false;
      state.posterCancelRequested = false;
      btnExportPoster.classList.remove('rendering');
      btnExportPoster.textContent = 'HD Poster · 2560×1440 (50k Rays)';
      posterProgressWrap.classList.add('hidden');
    }
  });

  // Optical Bench Interactive Pointer Manipulation (2D Drag/Pan + 3D Orbit)
  let dragMode: 'none' | 'element' | 'pan' | 'orbit' = 'none';
  let dragTargetId: string | null = null;
  let dragOffsetZ = 0;
  let dragOffsetY = 0;
  let panStartScreen = { x: 0, y: 0 };
  let panStartOffset = { z: 0, y: 0 };
  let orbitStartCam = { yaw: 0, pitch: 0 };

  benchCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

  benchCanvas.addEventListener('pointerdown', (e) => {
    const rect = benchCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (state.viewMode === '3d') {
      dragMode = 'orbit';
      panStartScreen = { x: sx, y: sy };
      orbitStartCam = { yaw: state.camera3D.yaw, pitch: state.camera3D.pitch };
      benchCanvas.setPointerCapture(e.pointerId);
      benchCanvas.style.cursor = 'grabbing';
      return;
    }

    if (!lastTransform) return;
    const [wz, wy] = lastTransform.screenToWorld(sx, sy);

    if (e.button === 2 || e.shiftKey) {
      dragMode = 'pan';
      panStartScreen = { x: sx, y: sy };
      panStartOffset = { ...state.pan };
      benchCanvas.setPointerCapture(e.pointerId);
      benchCanvas.style.cursor = 'grabbing';
      return;
    }

    const hitId = hitTestBench(state.system, wz, wy);
    if (hitId) {
      stopOptimizer();
      dragMode = 'element';
      dragTargetId = hitId;
      state.selectedId = hitId;
      if (hitId === '__sensor__') {
        dragOffsetZ = state.system.sensorZ - wz;
      } else if (hitId === '__aperture__') {
        dragOffsetZ = state.system.aperture.z - wz;
      } else {
        const el = state.system.elements.find((item) => item.id === hitId);
        if (el) {
          dragOffsetZ = el.z - wz;
          dragOffsetY = el.kind === 'prism' ? el.y - wy : 0;
        }
        rebuildElementInspector();
      }
      benchCanvas.setPointerCapture(e.pointerId);
      benchCanvas.style.cursor = 'ew-resize';
    } else {
      dragMode = 'pan';
      panStartScreen = { x: sx, y: sy };
      panStartOffset = { ...state.pan };
      benchCanvas.setPointerCapture(e.pointerId);
      benchCanvas.style.cursor = 'grabbing';
    }
  });

  benchCanvas.addEventListener('pointermove', (e) => {
    const rect = benchCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (state.viewMode === '3d') {
      if (dragMode === 'orbit') {
        const dx = sx - panStartScreen.x;
        const dy = sy - panStartScreen.y;
        state.camera3D.yaw = orbitStartCam.yaw + dx * 0.009;
        state.camera3D.pitch = Math.max(-1.22, Math.min(1.22, orbitStartCam.pitch + dy * 0.008));
        update3DCursorTelemetry();
      }
      return;
    }

    if (!lastTransform) return;
    const [wz, wy] = lastTransform.screenToWorld(sx, sy);
    hudCursor.textContent = `z: ${wz.toFixed(1)} mm · y: ${wy.toFixed(1)} mm`;

    if (dragMode === 'pan') {
      const dz = (sx - panStartScreen.x) / lastTransform.scale;
      const dy = -(sy - panStartScreen.y) / lastTransform.scale;
      state.pan.z = panStartOffset.z - dz;
      state.pan.y = panStartOffset.y - dy;
      return;
    }

    if (dragMode === 'element' && dragTargetId) {
      if (dragTargetId === '__sensor__') {
        state.system.sensorZ = Math.min(120, Math.max(12, wz + dragOffsetZ));
        syncGlobalControls();
        markDirty(true);
      } else if (dragTargetId === '__aperture__') {
        state.system.aperture.z = Math.min(55, Math.max(-68, wz + dragOffsetZ));
        syncGlobalControls();
        markDirty(true);
      } else {
        const el = state.system.elements.find((item) => item.id === dragTargetId);
        if (el) {
          el.z = Math.min(55, Math.max(-68, wz + dragOffsetZ));
          if (el.kind === 'prism') {
            el.y = Math.min(34, Math.max(-34, wy + dragOffsetY));
          }
          rebuildElementInspector();
          markDirty(true);
        }
      }
      return;
    }

    const hitId = hitTestBench(state.system, wz, wy);
    state.hoveredId = hitId;
    benchCanvas.style.cursor = hitId ? 'grab' : 'crosshair';
  });

  const endDrag = (e: PointerEvent) => {
    if (dragMode !== 'none') {
      dragMode = 'none';
      dragTargetId = null;
      benchCanvas.style.cursor =
        state.viewMode === '3d' ? 'grab' : state.hoveredId ? 'grab' : 'crosshair';
      try {
        benchCanvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }
    }
  };

  benchCanvas.addEventListener('pointerup', endDrag);
  benchCanvas.addEventListener('pointercancel', endDrag);

  benchCanvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.11 : 1 / 1.11;
      if (state.viewMode === '3d') {
        state.camera3D.zoom = Math.min(2.8, Math.max(0.5, state.camera3D.zoom * factor));
        update3DCursorTelemetry();
      } else {
        state.zoom = Math.min(4.2, Math.max(0.45, state.zoom * factor));
      }
    },
    { passive: false }
  );
}

// ============================================================================
// Telemetry HUD, Diagnostics Bay & Main 60fps Render Loop
// ============================================================================

function updateMetricsHUD(metrics: OpticalMetrics): void {
  mEfl.textContent = Math.abs(metrics.eflMm) > 1 ? `${metrics.eflMm.toFixed(1)} mm` : 'Prism';
  mFnum.textContent = `f/${metrics.fNumber.toFixed(2)}`;
  mRms.textContent =
    metrics.rmsSpotRadiusMm < 0.5
      ? `${(metrics.rmsSpotRadiusMm * 1000).toFixed(0)} µm`
      : `${metrics.rmsSpotRadiusMm.toFixed(2)} mm`;
  mLca.textContent =
    Math.abs(metrics.lcaMm) < 0.5
      ? `${(metrics.lcaMm * 1000).toFixed(0)} µm`
      : `${metrics.lcaMm.toFixed(2)} mm`;
  mTrans.textContent = `${(metrics.avgTransmission * 100).toFixed(1)}%`;
}

function renderInterferogramOnly(metrics: OpticalMetrics): void {
  if (!cachedWave) {
    cachedWave = computeWaveTimed(metrics);
  }
  const c2 = syncCanvasSize(mtfCanvas);
  const opdScale = cachedWave.pvWaves > 8 ? 8 / cachedWave.pvWaves : 1.0;
  const ifg = synthesizeInterferogram(cachedWave, {
    size: 80,
    tiltFringesX: state.ifgTiltX,
    tiltFringesY: state.ifgTiltY,
    phaseRad: state.ifgPhaseRad,
    doublePass: 2,
    opdScale,
  });
  renderInterferogram(c2.ctx, c2.w, c2.h, ifg);
}

function renderDiagnosticsPanel(metrics: OpticalMetrics): void {
  const c1 = syncCanvasSize(spotCanvas);
  const c2 = syncCanvasSize(mtfCanvas);
  const c3 = syncCanvasSize(spectralCanvas);

  const compareOverlay: MtfCompareOverlay | null =
    state.compareActive && state.pinnedRef
      ? {
          refMetrics: state.pinnedRef.metrics,
          delta: computeComparatorDelta(state.pinnedRef.metrics, metrics),
        }
      : null;

  if (state.diagTab === 'core') {
    renderSpotDiagram(
      c1.ctx,
      c1.w,
      c1.h,
      metrics,
      compareOverlay ? compareOverlay.refMetrics : null
    );
    renderMtfChart(c2.ctx, c2.w, c2.h, metrics, compareOverlay);
    renderSpectralChart(c3.ctx, c3.w, c3.h, metrics);
  } else if (state.diagTab === 'aberrations') {
    renderRayInterceptFan(c1.ctx, c1.w, c1.h, metrics.tangentialFan, 'T-FAN (Δy)', 'Pupil Py');
    renderRayInterceptFan(c2.ctx, c2.w, c2.h, metrics.sagittalFan, 'S-FAN (Δx)', 'Pupil Px');
    renderSeidelChart(c3.ctx, c3.w, c3.h, metrics);
  } else if (state.diagTab === 'wavefront') {
    if (!cachedWave) {
      cachedWave = computeWaveTimed(metrics);
    }
    renderWavefrontMap(c1.ctx, c1.w, c1.h, cachedWave);
    renderCoherentPsf(c2.ctx, c2.w, c2.h, cachedWave);
    renderZernikeChart(c3.ctx, c3.w, c3.h, cachedWave);
  } else {
    // Wave 6 (M24 / M25 / M26): Through-Focus MTF & DoF · Twyman-Green Interferogram · 0°/7°/14° Multi-Field Matrix
    if (!cachedThroughFocus) {
      const subjectDist =
        state.focusPull.enabled &&
        cachedFocusPull &&
        cachedFocusPull.valid &&
        Number.isFinite(cachedFocusPull.objectDistanceM)
          ? cachedFocusPull.objectDistanceM * 1000
          : 3000;
      cachedThroughFocus = computeThroughFocusProfile(state.system, metrics, {
        subjectDistanceMm: subjectDist,
      });
    }
    if (!cachedWave) {
      cachedWave = computeWaveTimed(metrics);
    }
    if (!cachedMultiField) {
      cachedMultiField = computeMultiFieldMatrix(state.system, metrics);
    }
    const opdScale = cachedWave.pvWaves > 8 ? 8 / cachedWave.pvWaves : 1.0;
    const ifg = synthesizeInterferogram(cachedWave, {
      size: 80,
      tiltFringesX: state.ifgTiltX,
      tiltFringesY: state.ifgTiltY,
      phaseRad: state.ifgPhaseRad,
      doublePass: 2,
      opdScale,
    });
    renderThroughFocusChart(c1.ctx, c1.w, c1.h, cachedThroughFocus);
    renderInterferogram(c2.ctx, c2.w, c2.h, ifg);
    renderMultiFieldMatrix(c3.ctx, c3.w, c3.h, cachedMultiField);
  }
}

let lastSensorRenderMs = 0;
let lastWebcamFrameMs = 0;
let lastOptStepMs = 0;
let lastIfgFrameMs = 0;
let lastPerfHudMs = 0;
let lastFrameMs = 0;

function frame(nowMs: number): void {
  const rawDeltaMs = lastFrameMs > 0 ? Math.max(0.5, nowMs - lastFrameMs) : 16.67;
  const dtSec = Math.min(0.08, Math.max(0.001, rawDeltaMs * 0.001));
  lastFrameMs = nowMs;
  let raysTracedThisFrame = 0;

  // M27 Guided Cinema Lens Museum Tour auto-advance & subtle 3D cutaway orbit
  if (state.tour.active) {
    const stepped = stepMuseumTour(state.tour, dtSec);
    state.tour = stepped.state;
    if (stepped.chapterChanged) {
      applyTourChapter();
    } else {
      tourProgressFill.style.width = `${Math.round(stepped.progress * 100)}%`;
      if (state.tour.playing && state.viewMode === '3d') {
        state.camera3D.yaw += dtSec * 0.14;
        update3DCursorTelemetry();
      }
    }
  }

  // M11 Animated Damped Least Squares Auto-Optimizer (1 step every ~55ms so user watches rays focus live!)
  if (state.optimizer && nowMs - lastOptStepMs >= 55) {
    lastOptStepMs = nowMs;
    state.optimizer = stepDampedLeastSquares(state.system, state.optimizer);
    const opt = state.optimizer;
    syncGlobalControls();
    rebuildElementInspector();
    markDirty(true);

    const fmtRms = (v: number) => (v < 0.5 ? `${(v * 1000).toFixed(0)}µm` : `${v.toFixed(2)}mm`);
    if (opt.converged) {
      optToastEl.textContent = `DLS Converged (#${opt.iteration}) · RMS ${fmtRms(opt.initialRmsMm)} → ${fmtRms(opt.currentRmsMm)}`;
      state.optToastHideAt = nowMs + 3400;
      stopOptimizer();
    } else {
      optToastEl.textContent = `DLS Optimizing #${opt.iteration}/${opt.maxIterations} · RMS ${fmtRms(opt.initialRmsMm)} → ${fmtRms(opt.currentRmsMm)}`;
    }
  }

  if (!state.optimizer && state.optToastHideAt > 0 && nowMs >= state.optToastHideAt) {
    optToastEl.classList.add('hidden');
    state.optToastHideAt = 0;
  }

  // Optional animated source angle sweep for live caustic / dispersion showcase
  if (state.sweepActive) {
    const baseAmp = state.activePresetId === 'sf11-prism-caustics' ? 6.5 : 14;
    const centerAng = state.activePresetId === 'sf11-prism-caustics' ? 30 : 0;
    state.system.sourceAngleDeg = centerAng + Math.sin(nowMs * 0.0011) * baseAmp;
    ctrlSrcAngle.value = String(state.system.sourceAngleDeg);
    valSrcAngle.textContent = `${state.system.sourceAngleDeg.toFixed(1)}°`;
    state.dirtyPhysics = true;
    cachedWave = null;
    cachedThroughFocus = null;
    cachedMultiField = null;
    cachedBundle3D = null;
    causticAccumulator.reset();
    if (nowMs - lastSensorRenderMs > 75) {
      state.dirtySensor = true;
    }
  }

  // M22 Smooth Cinema Focus-Pull Rack Animation (Near 0.8 m <-> Infinity)
  if (state.focusPull.animating && cachedMetrics) {
    const nextNorm = stepFocusPullPhase(state.focusPull, dtSec);
    const fpAnalysis = analyzeFocusPull(state.system, cachedMetrics, nextNorm);
    cachedFocusPull = fpAnalysis;
    if (fpAnalysis.valid) {
      state.system.sensorZ = fpAnalysis.targetSensorZ;
      ctrlSensorZ.value = String(state.system.sensorZ);
      valSensorZ.textContent = `${state.system.sensorZ.toFixed(1)} mm`;
      syncFocusPullControls(cachedMetrics);
      state.dirtyPhysics = true;
      cachedWave = null;
      cachedThroughFocus = null;
      cachedMultiField = null;
      cachedBundle3D = null;
      causticAccumulator.reset();
      if (nowMs - lastSensorRenderMs > 55) {
        state.dirtySensor = true;
      }
    } else {
      state.focusPull.animating = false;
      syncFocusPullControls(cachedMetrics);
    }
  }

  // Recompute optical ray fan & full analytical diagnostics only when modified
  if (state.dirtyPhysics || !cachedTrace || !cachedMetrics) {
    cachedTrace = traceBenchFan(state.system);
    cachedMetrics = analyzeOpticalSystem(state.system);
    raysTracedThisFrame += cachedTrace.rays.length + 770;
    cachedWave = null;
    cachedThroughFocus = null;
    cachedMultiField = null;
    cachedBundle3D = null;
    updateMetricsHUD(cachedMetrics);
    syncThermalControls(cachedMetrics);
    syncFocusPullControls(cachedMetrics);
    renderDiagnosticsPanel(cachedMetrics);
    evaluateAndSyncChallenges(cachedMetrics, cachedTrace);
    state.dirtyPhysics = false;
  }

  // M25 Smooth PZT phase-stepping interferogram animation while TF · IFG tab is active (~30fps)
  if (state.diagTab === 'focus-ifg' && cachedMetrics && nowMs - lastIfgFrameMs >= 33) {
    state.ifgPhaseRad = (state.ifgPhaseRad + dtSec * 1.45) % (Math.PI * 2);
    renderInterferogramOnly(cachedMetrics);
    lastIfgFrameMs = nowMs;
  }

  // M17 Live webcam frame ingestion (~16fps so optical bench stays silky at 60fps)
  if (state.webcamActive && state.sceneId === 'user-photo' && nowMs - lastWebcamFrameMs >= 60) {
    if (sensorRenderer.updateFromWebcam(webcamVideo)) {
      state.dirtySensor = true;
      lastWebcamFrameMs = nowMs;
    }
  }

  // Render primary 60fps optical bench (2D Dark-Room Bench OR M14 Interactive 3D Cutaway Barrel)
  const bench = syncCanvasSize(benchCanvas);
  if (state.viewMode === '3d') {
    if (!cachedBundle3D) {
      cachedBundle3D = trace3DBundle(state.system);
      raysTracedThisFrame += cachedBundle3D.length;
    }
    render3DCutawayBarrel(
      bench.ctx,
      bench.w,
      bench.h,
      state.system,
      cachedBundle3D,
      cachedMetrics,
      state.camera3D,
      state.selectedId
    );
  } else {
    lastTransform = computeBenchTransform(
      state.system,
      bench.w,
      bench.h,
      state.pan,
      state.zoom
    );

    if (state.showCaustics) {
      const beforeCaustics = causticAccumulator.totalRays;
      const batch = state.sweepActive || state.optimizer || state.focusPull.animating ? 85 : 140;
      causticAccumulator.step(state.system, lastTransform, batch);
      raysTracedThisFrame += Math.max(0, causticAccumulator.totalRays - beforeCaustics);
    }

    renderOpticalBench(bench.ctx, state.system, cachedTrace, cachedMetrics, lastTransform, {
      selectedId: state.selectedId,
      hoveredId: state.hoveredId,
      showCaustics: state.showCaustics,
      showNormals: false,
      showGrid: state.showGrid,
      pulsePhase: nowMs * 0.001,
      causticCanvas: state.showCaustics ? causticAccumulator.canvas : null,
    });
  }

  // Render virtual camera sensor preview (throttled lightly while dragging for silky 60fps bench!)
  if (state.dirtySensor && nowMs - lastSensorRenderMs >= 28) {
    const sens = syncCanvasSize(sensorCanvas);
    const compareOpt: SensorCompareOptions | null =
      state.compareActive && state.pinnedRef
        ? {
            active: true,
            refPinnedAtMs: state.pinnedRef.pinnedAtMs,
            refLabel: state.pinnedRef.label,
            refSystem: state.pinnedRef.system,
            refMetrics: state.pinnedRef.metrics,
            splitRatio: state.compareSplit,
            delta: computeComparatorDelta(state.pinnedRef.metrics, cachedMetrics),
          }
        : null;
    sensorRenderer.render(sens.ctx, sens.w, sens.h, state.system, cachedMetrics, state.sceneId, {
      compare: compareOpt,
      focusPull: cachedFocusPull,
      focusPullActive: state.focusPull.enabled,
    });
    state.dirtySensor = false;
    lastSensorRenderMs = nowMs;
  }

  // M29 Real-Time Frame-Budget & Ray-Throughput Performance HUD Telemetry
  perfTracker.recordFrame(rawDeltaMs, raysTracedThisFrame, causticAccumulator.totalRays, 6000);
  if (state.perfHudOpen && nowMs - lastPerfHudMs >= 110) {
    updatePerfHudUI();
    lastPerfHudMs = nowMs;
  }

  requestAnimationFrame(frame);
}

// Re-render diagnostic canvases cleanly on window resize
window.addEventListener('resize', () => {
  state.dirtyPhysics = true;
  state.dirtySensor = true;
  causticAccumulator.reset();
  redrawTolerancePanel();
});

// Boot Photonic Bench
buildPresetBar();
syncSceneTabs();
syncDiagTabs();
syncViewMode();
syncGlobalControls();
syncComparatorControls();
rebuildElementInspector();
redrawTolerancePanel();
bindUIEvents();
requestAnimationFrame(frame);
